import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { getWsBaseUrl } from '../config.js';
import { getSessionHeaders, getStreamingHost } from './session.js';
import { logger } from '../logger.js';
import type { Candle, Tick } from '@capital-trader/shared';

interface WsSubscription {
  epic: string;
  type: 'ohlc' | 'quote';
}

export class CapitalWsClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private subscriptions: WsSubscription[] = [];
  private reconnectDelay = 1000;
  private maxReconnectDelay = 30000;
  private isConnecting = false;
  private cst = '';
  private securityToken = '';
  private quoteSampleLogged = true; // set false to debug quote payload

  async connect(): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;

    try {
      const headers = await getSessionHeaders();
      this.cst = headers.CST;
      this.securityToken = headers['X-SECURITY-TOKEN'];

      // Use streaming host from session response, fall back to config
      const sessionHost = getStreamingHost();
      const url = sessionHost
        ? sessionHost.replace(/\/$/, '') + '/connect'
        : getWsBaseUrl();

      logger.info(`Connecting to Capital.com WebSocket: ${url}`);

      this.ws = new WebSocket(url, {
        headers: {
          'X-SECURITY-TOKEN': this.securityToken,
          CST: this.cst,
        },
      });

      this.ws.on('open', () => {
        logger.info('Capital.com WebSocket connected');
        this.reconnectDelay = 1000;
        this.isConnecting = false;
        this.startPing();
        // Resubscribe to any existing subscriptions
        for (const sub of this.subscriptions) {
          this.sendSubscribe(sub);
        }
        this.emit('connected');
      });

      this.ws.on('message', (data) => {
        try {
          const raw = data.toString();
          const msg = JSON.parse(raw);
          logger.debug(`WS recv: ${msg.destination || 'unknown'}`, { size: raw.length });
          this.handleMessage(msg);
        } catch (e) {
          logger.error('Failed to parse WS message', { error: String(e) });
        }
      });

      this.ws.on('close', (code, reason) => {
        logger.warn(`Capital.com WebSocket closed: ${code} ${reason}`);
        this.isConnecting = false;
        this.stopPing();
        this.scheduleReconnect();
      });

      this.ws.on('error', (err) => {
        logger.error('Capital.com WebSocket error', { error: err.message });
        this.isConnecting = false;
      });
    } catch (err) {
      this.isConnecting = false;
      logger.error('Failed to connect WebSocket', { error: String(err) });
      this.scheduleReconnect();
    }
  }

  subscribeOhlc(epic: string): void {
    const sub: WsSubscription = { epic, type: 'ohlc' };
    if (!this.subscriptions.find((s) => s.epic === epic && s.type === 'ohlc')) {
      this.subscriptions.push(sub);
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendSubscribe(sub);
    }
  }

  subscribeQuote(epic: string): void {
    const sub: WsSubscription = { epic, type: 'quote' };
    if (!this.subscriptions.find((s) => s.epic === epic && s.type === 'quote')) {
      this.subscriptions.push(sub);
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendSubscribe(sub);
    }
  }

  private sendSubscribe(sub: WsSubscription): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    if (sub.type === 'ohlc') {
      this.ws.send(JSON.stringify({
        destination: 'OHLCMarketData.subscribe',
        correlationId: `ohlc_${sub.epic}_${Date.now()}`,
        cst: this.cst,
        securityToken: this.securityToken,
        payload: { epics: [sub.epic], resolutions: ['MINUTE'] },
      }));
    } else {
      this.ws.send(JSON.stringify({
        destination: 'marketData.subscribe',
        correlationId: `quote_${sub.epic}_${Date.now()}`,
        cst: this.cst,
        securityToken: this.securityToken,
        payload: { epics: [sub.epic] },
      }));
    }

    logger.debug(`Subscribed to ${sub.type} for ${sub.epic}`);
  }

  private handleMessage(msg: any): void {
    const dest = msg.destination;

    if (dest === 'OHLCMarketData' || dest === 'ohlc') {
      const payload = msg.payload;
      if (payload && payload.epic) {
        const candle: Candle = {
          timestamp: new Date(payload.t || payload.snapshotTime || Date.now()).getTime(),
          open: payload.o ?? payload.openPrice ?? 0,
          high: payload.h ?? payload.highPrice ?? 0,
          low: payload.l ?? payload.lowPrice ?? 0,
          close: payload.c ?? payload.closePrice ?? 0,
          volume: payload.v ?? payload.volume,
        };
        this.emit('ohlc', { epic: payload.epic, candle, resolution: payload.resolution || 'MINUTE' });
      }
    } else if (dest === 'quote' || dest === 'marketData') {
      const payload = msg.payload;
      if (!this.quoteSampleLogged) {
        this.quoteSampleLogged = true;
        logger.info(`QUOTE SAMPLE (full msg): ${JSON.stringify(msg).slice(0, 500)}`);
      }
      const epic = payload?.epic || msg.epic;
      if (epic && payload) {
        const bid = payload.bid ?? 0;
        const ask = payload.ofr ?? payload.ask ?? 0;
        if (bid > 0 || ask > 0) {
          const tick: Tick = {
            timestamp: Date.now(),
            bid,
            ask,
            mid: (bid + ask) / 2,
          };
          this.emit('tick', { epic, tick });
        }
      } else if (!this.quoteSampleLogged) {
        logger.warn(`Quote message missing epic or payload: ${JSON.stringify(msg).slice(0, 300)}`);
      }
    } else if (dest === 'ping' || dest === 'heartbeat') {
      // heartbeat response, ignore
    } else {
      // Log unknown messages for debugging
      logger.debug(`WS unknown destination: ${dest}`, { payload: JSON.stringify(msg).slice(0, 200) });
    }
  }

  private startPing(): void {
    this.stopPing();
    // Capital.com drops idle connections after ~30s, ping every 25s
    this.pingInterval = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.ping();
      }
    }, 25_000);
  }

  private stopPing(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimeout) return;
    logger.info(`Reconnecting in ${this.reconnectDelay}ms...`);
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
  }

  disconnect(): void {
    this.stopPing();
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subscriptions = [];
  }
}
