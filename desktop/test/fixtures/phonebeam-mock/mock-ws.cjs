'use strict';

/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * 零依赖 RFC6455（WebSocket）最小编解码 + 客户端，仅服务本目录 phonebeam-mock 夹具。
 * 不实现分片、压缩、扩展与完整重连逻辑；夹具场景单帧文本/二进制足够。
 * 协议字段依据 docs/45 §2.3 与附录 A。
 */

const net = require('node:net');
const crypto = require('node:crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** 编码一帧（服务端发出的帧不掩码）。opcode: 1=text, 2=binary, 8=close, 9=ping。 */
function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([header, payload]);
}

/**
 * 挂载服务端 socket，返回一个会话句柄。
 * handlers: { onMessage(payload: Buffer, opcode: number), onClose() }
 * 句柄: { sendText(obj|Buffer), sendBinary(Buffer), close(code, reason), socket }
 */
function attachServerSocket(socket, handlers) {
  let buf = Buffer.alloc(0);
  let closed = false;

  const session = {
    socket,
    sendText(data) {
      const payload = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
      if (!closed) socket.write(encodeFrame(1, payload));
    },
    sendBinary(data) {
      if (!closed) socket.write(encodeFrame(2, data));
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      closed = true;
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      socket.write(encodeFrame(8, Buffer.concat([payload, Buffer.from(reason)])));
      socket.end();
      handlers.onClose && handlers.onClose();
    },
  };

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    // 循环解析当前缓冲里的完整帧
    for (;;) {
      if (buf.length < 2) return;
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) === 0x80;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      let payload = buf.slice(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.slice(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      }
      buf = buf.slice(offset + maskLen + len);

      if (opcode === 8) {
        session.close(1000, 'peer close');
        return;
      }
      if (opcode === 9) {
        // pong
        if (!closed) socket.write(encodeFrame(10, payload));
        continue;
      }
      if (opcode === 1 || opcode === 2) {
        handlers.onMessage && handlers.onMessage(payload, opcode);
      }
    }
  });

  socket.on('close', () => {
    if (!closed) {
      closed = true;
      handlers.onClose && handlers.onClose();
    }
  });
  socket.on('error', () => {
    if (!closed) {
      closed = true;
      handlers.onClose && handlers.onClose();
    }
  });

  return session;
}

/**
 * 最小 WS 客户端（供 smoke/单测连接夹具服务端）。
 * @returns {Promise<{send(obj), sendText(data), sendBinary(data), onMessage(cb), close(), socket}>}
 */
function createClient(url) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      return reject(err);
    }
    const port = Number(parsed.port || (parsed.protocol === 'wss:' ? 443 : 80));
    const host = parsed.hostname;

    const socket = net.connect(port, host, () => {
      const key = crypto.randomBytes(16).toString('base64');
      const handshake =
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`;
      socket.write(handshake);
    });

    let upgraded = false;
    let buf = Buffer.alloc(0);
    const messageCbs = [];
    const closeCbs = [];
    const buffered = [];

    const client = {
      socket,
      send(obj) {
        this.sendText(Buffer.from(JSON.stringify(obj)));
      },
      sendText(data) {
        const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        socket.write(encodeFrame(1, payload));
      },
      sendBinary(data) {
        socket.write(encodeFrame(2, data));
      },
      onMessage(cb) {
        messageCbs.push(cb);
        for (const m of buffered) cb(m.payload, m.opcode);
      },
      onClose(cb) {
        closeCbs.push(cb);
      },
      close(code = 1000, reason = '') {
        const payload = Buffer.alloc(2);
        payload.writeUInt16BE(code, 0);
        socket.write(encodeFrame(8, Buffer.concat([payload, Buffer.from(reason)])));
        socket.end();
      },
    };

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.slice(0, idx).toString('utf8');
        buf = buf.slice(idx + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) {
          socket.destroy();
          return reject(new Error('WebSocket 握手失败：' + head.split('\r\n')[0]));
        }
        upgraded = true;
        resolve(client);
      }
      for (;;) {
        if (buf.length < 2) return;
        const b0 = buf[0];
        const b1 = buf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) === 0x80;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        let payload = buf.slice(offset + maskLen, offset + maskLen + len);
        if (masked) {
          const mask = buf.slice(offset, offset + 4);
          payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
        }
        buf = buf.slice(offset + maskLen + len);
        if (opcode === 8) {
          socket.end();
          return;
        }
        if (opcode === 1 || opcode === 2) {
          buffered.push({ payload, opcode });
          for (const cb of messageCbs) cb(payload, opcode);
        }
      }
    });

    socket.on('close', () => {
      for (const cb of closeCbs) cb();
    });
    socket.on('error', reject);
  });
}

module.exports = { encodeFrame, attachServerSocket, createClient, GUID };
