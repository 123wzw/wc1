const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'whiteboard.json');
const SAVE_INTERVAL = 2000;

app.use(express.static(path.join(__dirname, 'public')));

let whiteboardState = [];
let stateVersion = 0;
let seqCounter = 0;
let clientIdCounter = 0;
const clients = new Map();
const pendingStrokes = new Map();

let isSaving = false;
let savePending = false;
let lastSaveTime = 0;

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf-8');
      const data = JSON.parse(raw);
      if (Array.isArray(data.state)) {
        whiteboardState = data.state;
        stateVersion = data.version || 0;
        seqCounter = data.seq || 0;
        console.log(`[✓] 加载历史数据成功: ${whiteboardState.length} 个对象, 版本 v${stateVersion}`);
        return;
      }
    }
    console.log('[i] 未找到历史数据，从空白开始');
  } catch (e) {
    console.error('[✗] 加载历史数据失败:', e.message);
    whiteboardState = [];
    stateVersion = 0;
  }
}

function saveState(force = false) {
  const now = Date.now();
  if (!force && now - lastSaveTime < SAVE_INTERVAL) {
    savePending = true;
    return;
  }

  if (isSaving) {
    savePending = true;
    return;
  }

  isSaving = true;
  savePending = false;
  lastSaveTime = now;

  const data = {
    version: stateVersion,
    seq: seqCounter,
    state: whiteboardState,
    savedAt: now
  };

  const tmpFile = DATA_FILE + '.tmp';
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 0), 'utf-8');
    if (fs.existsSync(DATA_FILE)) {
      fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak');
    }
    fs.renameSync(tmpFile, DATA_FILE);
    console.log(`[✓] 状态已保存, v${stateVersion}, ${whiteboardState.length} 个对象`);
  } catch (e) {
    console.error('[✗] 保存状态失败:', e.message);
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (_) {}
  } finally {
    isSaving = false;
    if (savePending) {
      setTimeout(() => saveState(true), 500);
    }
  }
}

setInterval(() => {
  if (savePending) {
    saveState(true);
  }
}, SAVE_INTERVAL);

function nextSeq() {
  return ++seqCounter;
}

function incrementVersion() {
  return ++stateVersion;
}

function broadcast(data, excludeId = null) {
  const msg = JSON.stringify(data);
  for (const [id, ws] of clients) {
    if (id !== excludeId && ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function sendToClient(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function findObjectIndex(id) {
  return whiteboardState.findIndex((o) => o.id === id);
}

wss.on('connection', (ws) => {
  const clientId = ++clientIdCounter;
  clients.set(clientId, ws);

  console.log(`[+] Client ${clientId} connected. Total: ${clients.size}`);

  sendToClient(ws, {
    type: 'init',
    clientId: clientId,
    version: stateVersion,
    seq: seqCounter,
    state: whiteboardState,
    userCount: clients.size
  });

  broadcast(
    {
      type: 'userCount',
      userCount: clients.size
    },
    clientId
  );

  ws.on('message', (message) => {
    let data;
    try {
      data = JSON.parse(message);
    } catch (e) {
      console.error('Invalid JSON:', e);
      return;
    }

    const seq = nextSeq();
    data.seq = seq;
    data.clientId = clientId;

    switch (data.type) {
      case 'drawStart': {
        const strokeObj = {
          id: data.strokeId,
          type: 'stroke',
          color: data.color,
          size: data.size,
          points: [data.point],
          completed: false,
          createdAt: Date.now(),
          owner: clientId
        };
        pendingStrokes.set(data.strokeId, strokeObj);
        data.version = incrementVersion();
        broadcast(data, clientId);
        break;
      }

      case 'drawContinue': {
        const stroke = pendingStrokes.get(data.strokeId);
        if (stroke) {
          stroke.points.push(data.point);
          data.version = incrementVersion();
        }
        broadcast(data, clientId);
        break;
      }

      case 'drawEnd': {
        const stroke = pendingStrokes.get(data.strokeId);
        if (stroke && data.object) {
          stroke.points = data.object.points;
          stroke.completed = true;
          whiteboardState.push(stroke);
          pendingStrokes.delete(data.strokeId);
          data.object.completed = true;
          data.version = incrementVersion();
          saveState();
        } else if (data.object) {
          data.object.completed = true;
          const idx = findObjectIndex(data.object.id);
          if (idx === -1) {
            whiteboardState.push(data.object);
          } else {
            whiteboardState[idx] = data.object;
          }
          data.version = incrementVersion();
          saveState();
        }
        broadcast(data, clientId);
        break;
      }

      case 'addGeometry': {
        if (data.object) {
          data.object.owner = clientId;
          data.object.createdAt = Date.now();
          const idx = findObjectIndex(data.object.id);
          if (idx === -1) {
            whiteboardState.push(data.object);
          } else {
            whiteboardState[idx] = data.object;
          }
          data.version = incrementVersion();
          saveState();
        }
        broadcast(data, clientId);
        break;
      }

      case 'clear': {
        whiteboardState = [];
        pendingStrokes.clear();
        data.version = incrementVersion();
        saveState(true);
        broadcast(data, clientId);
        break;
      }

      case 'syncRequest': {
        sendToClient(ws, {
          type: 'syncResponse',
          version: stateVersion,
          seq: seqCounter,
          state: whiteboardState
        });
        break;
      }

      case 'cursor': {
        broadcast(data, clientId);
        break;
      }

      case 'laser': {
        broadcast(data, clientId);
        break;
      }

      case 'laserOff': {
        broadcast(data, clientId);
        break;
      }

      default: {
        console.log(`Unknown message type from client ${clientId}:`, data.type);
      }
    }
  });

  ws.on('close', () => {
    clients.delete(clientId);
    console.log(`[-] Client ${clientId} disconnected. Total: ${clients.size}`);

    let lostCount = 0;
    for (const [strokeId, stroke] of pendingStrokes) {
      if (stroke.owner === clientId) {
        if (stroke.points.length >= 2) {
          stroke.completed = true;
          whiteboardState.push(stroke);
          lostCount++;
        }
        pendingStrokes.delete(strokeId);
      }
    }
    if (lostCount > 0) {
      console.log(`[i] 回收了 ${lostCount} 个未完成的笔画`);
      incrementVersion();
      saveState();
    }

    broadcast({
      type: 'userCount',
      userCount: clients.size
    });

    broadcast({
      type: 'cursorRemove',
      clientId: clientId
    });

    broadcast({
      type: 'laserOff',
      clientId: clientId
    });
  });

  ws.on('error', (err) => {
    console.error(`Client ${clientId} error:`, err.message);
  });
});

loadState();

server.listen(PORT, () => {
  console.log('========================================');
  console.log('  3D 虚拟白板服务已启动');
  console.log(`  本地访问: http://localhost:${PORT}`);
  console.log(`  数据文件: ${DATA_FILE}`);
  console.log('========================================');
});

process.on('SIGINT', () => {
  console.log('\n正在保存状态并关闭服务器...');
  saveState(true);
  wss.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });
});

process.on('uncaughtException', (err) => {
  console.error('未捕获的异常:', err);
  saveState(true);
  process.exit(1);
});
