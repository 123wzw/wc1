const WebSocket = require('ws');

const WS_URL = 'ws://localhost:3000';
const NUM_CLIENTS = 3;
const POINTS_PER_STROKE = 20;
const DELAY_BETWEEN_POINTS = 30;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rand(min, max) {
  return Math.random() * (max - min) + min;
}

class TestClient {
  constructor(id) {
    this.id = id;
    this.ws = null;
    this.clientId = null;
    this.strokeCount = 0;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(WS_URL);

      this.ws.on('open', () => {
        console.log(`[客户端${this.id}] 已连接`);
      });

      this.ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'init') {
          this.clientId = msg.clientId;
          console.log(`[客户端${this.id}] 初始化完成, clientId=${this.clientId}, 服务端版本 v${msg.version}`);
          resolve();
        }
      });

      this.ws.on('error', reject);
      this.ws.on('close', () => {
        console.log(`[客户端${this.id}] 断开连接`);
      });
    });
  }

  send(data) {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  async drawStroke() {
    this.strokeCount++;
    const strokeId = `test_${this.clientId}_${Date.now()}_${this.strokeCount}`;
    const color = ['#ff4444', '#44ff44', '#4488ff', '#ffff44'][this.id % 4];
    const size = 0.1;

    const baseX = (this.id - 1) * 4 - 2;
    const baseZ = rand(-5, 5);
    const points = [];

    for (let i = 0; i < POINTS_PER_STROKE; i++) {
      const t = i / (POINTS_PER_STROKE - 1);
      points.push([
        Math.round((baseX + t * 4 + rand(-0.3, 0.3)) * 1000) / 1000,
        Math.round((Math.sin(t * Math.PI * 2) * 0.5) * 1000) / 1000,
        Math.round((baseZ + rand(-0.2, 0.2)) * 1000) / 1000
      ]);
    }

    this.send({
      type: 'drawStart',
      strokeId: strokeId,
      color: color,
      size: size,
      point: points[0]
    });

    for (let i = 1; i < points.length; i++) {
      this.send({
        type: 'drawContinue',
        strokeId: strokeId,
        point: points[i]
      });
      await sleep(DELAY_BETWEEN_POINTS);
    }

    this.send({
      type: 'drawEnd',
      strokeId: strokeId,
      object: {
        id: strokeId,
        type: 'stroke',
        color: color,
        size: size,
        points: points,
        completed: true
      }
    });

    console.log(`[客户端${this.id}] 完成笔画 ${strokeId}, ${points.length} 个点`);
  }

  async placeGeometry() {
    const position = [
      Math.round(rand(-8, 8) * 1000) / 1000,
      0,
      Math.round(rand(-8, 8) * 1000) / 1000
    ];

    const shapes = ['cube', 'sphere', 'cylinder', 'cone'];
    const shape = shapes[Math.floor(Math.random() * shapes.length)];
    const colors = ['#ff4444', '#44ff44', '#4488ff', '#ffff44', '#ff44ff', '#44ffff'];
    const color = colors[Math.floor(Math.random() * colors.length)];
    const geomId = `geom_${this.clientId}_${Date.now()}`;

    this.send({
      type: 'addGeometry',
      object: {
        id: geomId,
        type: 'geometry',
        shape: shape,
        position: position,
        color: color,
        size: 0.2,
        rotation: [0, Math.random() * Math.PI * 2, 0],
        completed: true
      }
    });

    console.log(`[客户端${this.id}] 放置几何体 ${shape} ${geomId}`);
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function runConcurrentTest() {
  console.log('========================================');
  console.log('  多人并发测试开始');
  console.log(`  客户端数量: ${NUM_CLIENTS}`);
  console.log(`  每个笔画点数: ${POINTS_PER_STROKE}`);
  console.log(`  点间隔: ${DELAY_BETWEEN_POINTS}ms`);
  console.log('========================================\n');

  const clients = [];

  for (let i = 0; i < NUM_CLIENTS; i++) {
    const client = new TestClient(i);
    clients.push(client);
    await client.connect();
    await sleep(200);
  }

  console.log('\n=== 开始并发绘制 ===\n');

  const drawPromises = [];
  for (const client of clients) {
    drawPromises.push(
      (async () => {
        for (let s = 0; s < 2; s++) {
          await client.drawStroke();
          await sleep(100);
        }
      })()
    );
  }

  await Promise.all(drawPromises);

  console.log('\n=== 并发绘制完成，放置几何体 ===\n');

  for (const client of clients) {
    await client.placeGeometry();
    await sleep(50);
  }

  console.log('\n=== 等待数据持久化 ===');
  await sleep(3000);

  console.log('\n=== 检查服务端状态 ===');
  const checkWs = new WebSocket(WS_URL);
  await new Promise((resolve) => {
    checkWs.on('open', () => {
      checkWs.send(JSON.stringify({ type: 'syncRequest' }));
    });
    checkWs.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'syncResponse') {
        console.log(`服务端版本: v${msg.version}`);
        console.log(`对象总数: ${msg.state.length}`);
        const strokes = msg.state.filter((o) => o.type === 'stroke');
        const geoms = msg.state.filter((o) => o.type === 'geometry');
        console.log(`  - 笔画: ${strokes.length}`);
        console.log(`  - 几何体: ${geoms.length}`);

        const expectedStrokes = NUM_CLIENTS * 2;
        const expectedGeoms = NUM_CLIENTS;
        let passed = true;

        if (strokes.length === expectedStrokes) {
          console.log(`  ✓ 笔画数量正确 (${strokes.length}/${expectedStrokes})`);
        } else {
          console.log(`  ✗ 笔画数量错误 (${strokes.length}/${expectedStrokes})`);
          passed = false;
        }

        if (geoms.length === expectedGeoms) {
          console.log(`  ✓ 几何体数量正确 (${geoms.length}/${expectedGeoms})`);
        } else {
          console.log(`  ✗ 几何体数量错误 (${geoms.length}/${expectedGeoms})`);
          passed = false;
        }

        for (const stroke of strokes) {
          if (stroke.points && stroke.points.length === POINTS_PER_STROKE) {
            console.log(`  ✓ 笔画 ${stroke.id}: ${stroke.points.length} 点`);
          } else {
            console.log(`  ✗ 笔画 ${stroke.id}: ${stroke.points ? stroke.points.length : 0} 点 (预期 ${POINTS_PER_STROKE})`);
            passed = false;
          }
        }

        console.log('\n' + (passed ? '✓✓✓ 所有测试通过！' : '✗✗✗ 部分测试失败'));
        checkWs.close();
        resolve();
      }
    });
  });

  for (const client of clients) {
    client.close();
  }

  console.log('\n=== 测试完成 ===');
}

runConcurrentTest().catch((err) => {
  console.error('测试出错:', err);
  process.exit(1);
});
