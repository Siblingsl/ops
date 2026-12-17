/*
 * 夹具，不是真机；不得用于真机验收。
 *
 * phonebeam-mock 内嵌自定义元素 <phone-beam>（夹具实现）。
 * 契约依据 docs/45 §2.2、§7.4、附录 A：
 *  - 属性：ws（WS URL）
 *  - 状态：el.status = { ready, state, fps, idle, decoded, frames, config, error }；el.wsUrl
 *  - 方法：el.send(obj) / el.key(name) / el.tap(x,y) / el.swipe(x1,y1,x2,y2,ms) / el.text(s) / el.keyframe()
 *  - 事件：ready(detail=config)、stats({fps,idle,decoded}) 每秒、error、ended
 *  - 输入经 WS 转发，服务端记录到 /__log 供测试断言。
 *
 * 注意：本文件由夹具本地 HTTP 服务在运行时提供，不打进 renderer bundle。
 */
(function () {
  'use strict';

  if (customElements.get('phone-beam')) return;

  const VALID_KEYS = new Set([
    'back', 'home', 'recents', 'power', 'volume_up', 'volume_down', 'mute',
    'enter', 'delete', 'rotate', 'notifications', 'quick_settings',
    'keyboard', 'wake', 'paste',
  ]);

  class PhoneBeamElement extends HTMLElement {
    constructor() {
      super();
      this._ws = null;
      this._wsUrl = this.getAttribute('ws') || '';
      this._statsTimer = null;
      this._status = {
        ready: false,
        state: 'connecting',
        fps: 0,
        idle: true,
        decoded: 0,
        frames: 0,
        config: null,
        error: null,
      };
      this._shadow = this.attachShadow({ mode: 'open' });
      this._render();
    }

    get status() {
      return this._status;
    }

    get wsUrl() {
      return this._wsUrl;
    }

    connectedCallback() {
      const url = this.getAttribute('ws') || this._wsUrl;
      if (url) this._connect(url);
      this._statsTimer = setInterval(() => {
        if (!this._status.ready) return;
        this.dispatchEvent(new CustomEvent('stats', {
          detail: {
            fps: this._status.fps,
            idle: this._status.idle,
            decoded: this._status.decoded,
          },
        }));
      }, 1000);
    }

    disconnectedCallback() {
      if (this._statsTimer) clearInterval(this._statsTimer);
      this._closeWs();
    }

    attributeChangedCallback(name, oldValue, newValue) {
      if (name === 'ws') {
        this._wsUrl = newValue || '';
        if (this.isConnected) {
          this._closeWs();
          if (this._wsUrl) this._connect(this._wsUrl);
        }
      }
    }

    static get observedAttributes() {
      return ['ws'];
    }

    _render() {
      this._shadow.innerHTML = `
        <style>
          :host { display: block; width: 100%; height: 100%; }
          .stage { display: flex; flex-direction: column; align-items: center; justify-content: center;
            width: 100%; height: 100%; background: #3a3f47; color: #e6e8eb; gap: 10px; }
          .ph { width: 72%; aspect-ratio: 9/19; max-height: 78%; background: #565c66; border-radius: 18px;
            display: flex; align-items: center; justify-content: center; text-align: center; padding: 12px;
            box-sizing: border-box; font-size: 12px; }
          .tag { font-size: 11px; opacity: .7; }
        </style>
        <div class="stage">
          <div class="ph" data-role="placeholder">夹具占位画面</div>
          <div class="tag">夹具，不是真机；不得用于真机验收</div>
        </div>`;
    }

    _connect(url) {
      this._wsUrl = url;
      try {
        const ws = new WebSocket(url);
        this._ws = ws;
        ws.onopen = () => {
          this._status.state = 'connecting';
        };
        ws.onmessage = (ev) => {
          let msg;
          try {
            msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
          } catch {
            msg = null;
          }
          if (msg && msg.type === 'config') {
            this._status.config = msg;
            this._status.ready = true;
            this._status.state = 'ready';
            this._status.fps = Number(msg.fps || 30);
            this._status.idle = false;
            const placeholder = this._shadow.querySelector('[data-role="placeholder"]');
            if (placeholder) placeholder.textContent = `${msg.platform} · ${msg.device}`;
            this.dispatchEvent(new CustomEvent('ready', { detail: msg }));
          } else if (msg && msg.type === 'error') {
            this._status.error = msg.message || 'error';
            this.dispatchEvent(new CustomEvent('error', { detail: msg }));
          } else if (ev.data instanceof Blob || ev.data instanceof ArrayBuffer) {
            // 假二进制帧：计数（不做真实解码）
            this._status.frames += 1;
            this._status.decoded += 1;
          }
        };
        ws.onerror = () => {
          this._status.error = 'ws error';
          this.dispatchEvent(new CustomEvent('error', { detail: { message: 'ws error' } }));
        };
        ws.onclose = () => {
          this._status.state = 'ended';
          this.dispatchEvent(new CustomEvent('ended'));
        };
      } catch (err) {
        this._status.error = String(err);
        this.dispatchEvent(new CustomEvent('error', { detail: { message: String(err) } }));
      }
    }

    _closeWs() {
      if (this._ws) {
        try { this._ws.close(); } catch { /* ignore */ }
        this._ws = null;
      }
    }

    /** 发送任意 WS 消息（白名单由服务端/宿主控制）。 */
    send(obj) {
      if (this._ws && this._ws.readyState === WebSocket.OPEN) {
        this._ws.send(JSON.stringify(obj));
      }
    }

    /** 按键：name ∈ 15 个键名（§2.3）。 */
    key(name) {
      if (!VALID_KEYS.has(name)) return;
      this.send({ type: 'key', name });
    }

    /** 点按归一化坐标 0..1。 */
    tap(x, y) {
      this.send({ type: 'tap', x: clamp01(x), y: clamp01(y) });
    }

    /** 滑动归一化坐标 0..1，duration_ms。 */
    swipe(x1, y1, x2, y2, ms) {
      this.send({
        type: 'swipe',
        x1: clamp01(x1), y1: clamp01(y1),
        x2: clamp01(x2), y2: clamp01(y2),
        duration_ms: Number(ms || 300),
      });
    }

    /** 文本输入。 */
    text(s) {
      this.send({ type: 'text', text: String(s == null ? '' : s) });
    }

    /** 请求关键帧刷新。 */
    keyframe() {
      this.send({ type: 'keyframe' });
    }
  }

  function clamp01(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  customElements.define('phone-beam', PhoneBeamElement);
})();
