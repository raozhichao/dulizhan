import net from 'node:net';
import tls from 'node:tls';

export function smtpConfig(env = process.env) {
  const host = String(env.SMTP_HOST || '').trim();
  const from = String(env.SMTP_FROM || env.OEM_SELLER_EMAIL || '').trim();
  const port = Number(env.SMTP_PORT || 587);
  const user = String(env.SMTP_USER || '');
  const pass = String(env.SMTP_PASS || '');
  const secure = env.SMTP_SECURE === 'true' || port === 465;
  return {
    host, from, port, user, pass, secure,
    configured: Boolean(host && from && Number.isInteger(port) && port > 0 && port < 65536)
  };
}
function readReply(socket) {
  return new Promise((resolve, reject) => {
    let data = '';
    const onData = (chunk) => {
      data += chunk.toString('utf8');
      const lines = data.split(/\r?\n/).filter(line => line.length);
      if (!lines.length || !/^\d{3} /.test(lines.at(-1))) return;
      cleanup();
      const code = Number(lines.at(-1).slice(0, 3));
      if (code >= 400) reject(new Error('SMTP '+lines.at(-1)));
      else resolve(lines.at(-1));
    };
    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => { socket.off('data', onData); socket.off('error', onError); };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}
function command(socket, line) {
  const reply = readReply(socket);
  if (line != null) socket.write(line + '\r\n');
  return reply;
}
export async function sendSmtp({ to, subject, text }, env = process.env) {
  const cfg = smtpConfig(env);
  if (!cfg.configured) return false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to || ''))) throw new Error('SMTP recipient is not an email.');
  let socket = cfg.secure
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port });
  const arm = (sock) => {
    sock.setTimeout(10000);
    sock.on('timeout', () => sock.destroy(new Error('SMTP timed out')));
  };
  arm(socket);
  try {
    await command(socket, null);
    await command(socket, 'EHLO formline.local');
    if (!cfg.secure) {
      await command(socket, 'STARTTLS');
      const plain = socket;
      socket = tls.connect({ socket: plain, servername: cfg.host });
      arm(socket);
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      await command(socket, 'EHLO formline.local');
    }
    if (cfg.user) {
      await command(socket, 'AUTH LOGIN');
      await command(socket, Buffer.from(cfg.user).toString('base64'));
      await command(socket, Buffer.from(cfg.pass).toString('base64'));
    }
    await command(socket, 'MAIL FROM:<'+cfg.from+'>');
    await command(socket, 'RCPT TO:<'+to+'>');
    await command(socket, 'DATA');
    const body = [
      'From: '+cfg.from,
      'To: '+to,
      'Subject: '+String(subject || 'Formline').replace(/\r?\n/g, ' '),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      String(text || '').replace(/^\./gm, '..')
    ].join('\r\n')+'\r\n.';
    await command(socket, body);
    await command(socket, 'QUIT');
    socket.end();
    return true;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}
