const dgram = require('dgram');
const net = require('net');
const crypto = require('crypto');
const readline = require('readline');
const os = require('os');

const UDP_PORT = 41234;
const NODE_ID = crypto.randomBytes(3).toString('hex').toUpperCase();
const USERNAME = `${os.userInfo().username}@${NODE_ID}`;
// Общий ключ сети для сквозного шифрования AES-256-GCM
const NETWORK_KEY = crypto.scryptSync('ciphermesh-secret-network-2026', 'salt', 32);

const peers = new Map(); // ip:port -> socket
const messages = [];
let tcpPort = 0;

// Шифрование сообщения (AES-256-GCM)
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', NETWORK_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

// Расшифровка сообщения
function decrypt(payloadB64) {
  try {
    const buf = Buffer.from(payloadB64, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const encrypted = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', NETWORK_KEY, iv);
    decipher.setAuthTag(tag);
    return decipher.update(encrypted, null, 'utf8') + decipher.final('utf8');
  } catch {
    return '[Ошибка расшифровки пакета]';
  }
}

function logSystem(text) {
  messages.push(`\x1b[90m[${new Date().toLocaleTimeString()}] * ${text}\x1b[0m`);
  render();
}

function logChat(sender, text, isSelf = false) {
  const color = isSelf ? '\x1b[32m' : '\x1b[36m';
  messages.push(`\x1b[90m[${new Date().toLocaleTimeString()}]\x1b[0m ${color}${sender}:\x1b[0m ${text}`);
  render();
}

// 1. TCP-сервер узла для приема входящих P2P-соединений
const tcpServer = net.createServer((socket) => {
  const peerKey = `${socket.remoteAddress}:${socket.remotePort}`;
  peers.set(peerKey, socket);

  socket.on('data', (data) => {
    data.toString().trim().split('\n').forEach(line => {
      if (!line) return;
      const decrypted = decrypt(line);
      try {
        const packet = JSON.parse(decrypted);
        logChat(packet.sender, packet.text);
      } catch {}
    });
  });

  socket.on('close', () => { peers.delete(peerKey); render(); });
  socket.on('error', () => { peers.delete(peerKey); });
});

tcpServer.listen(0, () => {
  tcpPort = tcpServer.address().port;
  startDiscovery();
  logSystem(`Узел запущен | ID: ${NODE_ID} | TCP-порт: ${tcpPort}`);
});

// 2. UDP Auto-Discovery (поиск пиров в сети без центрального сервера)
function startDiscovery() {
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  udp.on('message', (msg, rinfo) => {
    const text = msg.toString();
    if (!text.startsWith('CIPHERMESH_HELLO:')) return;
    const [, remoteId, remotePortStr] = text.split(':');
    const remotePort = parseInt(remotePortStr, 10);

    if (remoteId === NODE_ID) return; // Игнорируем свои же маяки
    const peerAddr = `${rinfo.address}:${remotePort}`;

    if (!peers.has(peerAddr)) {
      const client = net.connect(remotePort, rinfo.address, () => {
        peers.set(peerAddr, client);
        logSystem(`Обнаружен и подключен пир: ${remoteId} (${peerAddr})`);
      });
      client.on('data', (data) => {
        data.toString().trim().split('\n').forEach(line => {
          if (!line) return;
          const decrypted = decrypt(line);
          try {
            const packet = JSON.parse(decrypted);
            logChat(packet.sender, packet.text);
          } catch {}
        });
      });
      client.on('close', () => { peers.delete(peerAddr); render(); });
      client.on('error', () => { peers.delete(peerAddr); });
    }
  });

  udp.bind(UDP_PORT, () => {
    udp.setBroadcast(true);
    setInterval(() => {
      const beacon = Buffer.from(`CIPHERMESH_HELLO:${NODE_ID}:${tcpPort}`);
      udp.send(beacon, 0, beacon.length, UDP_PORT, '255.255.255.255');
      udp.send(beacon, 0, beacon.length, UDP_PORT, '127.0.0.1');
    }, 2000);
  });
}

// Рассылка зашифрованного сообщения всем подключенным пирам
function broadcastMessage(text) {
  const payload = JSON.stringify({ sender: USERNAME, text });
  const encryptedLine = encrypt(payload) + '\n';
  for (const [, socket] of peers) {
    if (!socket.destroyed) socket.write(encryptedLine);
  }
  logChat(`${USERNAME} (Вы)`, text, true);
}

// 3. Консольный интерфейс
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function render() {
  readline.cursorTo(process.stdout, 0, 0);
  readline.clearScreenDown(process.stdout);
  console.log('\x1b[35m╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║        🔐 CIPHERMESH // DECENTRALIZED P2P ENCRYPTED MESSENGER        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝\x1b[0m');
  console.log(` 🆔 Ваш узел: \x1b[33m${USERNAME}\x1b[0m | Активных пиров: \x1b[32m${peers.size}\x1b[0m | Шифр: \x1b[36mAES-256-GCM\x1b[0m`);
  console.log('────────────────────────────────────────────────────────────────────────');
  
  const recent = messages.slice(-12);
  recent.forEach(m => console.log(` ${m}`));
  for (let i = recent.length; i < 12; i++) console.log('');
  
  console.log('────────────────────────────────────────────────────────────────────────');
  rl.prompt(true);
}

rl.setPrompt('\x1b[32mСообщение > \x1b[0m');
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '/exit') process.exit(0);
  if (trimmed) broadcastMessage(trimmed);
  render();
});

render();
