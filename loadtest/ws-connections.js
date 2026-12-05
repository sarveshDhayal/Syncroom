import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const fixtures = JSON.parse(open('./fixtures.json'));
const WS_URL = __ENV.WS_URL || 'ws://localhost:8080';
const TARGET_VUS = Number(__ENV.TARGET_VUS || 1000);

const e2eDeliveryLatency = new Trend('ws_e2e_delivery_latency_ms', true);
const ackLatency = new Trend('ws_ack_latency_ms', true);
const messagesSent = new Counter('ws_messages_sent');
const messagesDelivered = new Counter('ws_messages_delivered');
const wsErrorRate = new Rate('ws_errors');
const joinSuccess = new Counter('ws_join_success');

export const options = {
  scenarios: {
    ws_ramp: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: Math.round(TARGET_VUS * 0.25) },
        { duration: '15s', target: Math.round(TARGET_VUS * 0.5) },
        { duration: '20s', target: TARGET_VUS },
        { duration: '20s', target: TARGET_VUS },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
};

function uuidv4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function () {
  const user = fixtures.users[(__VU - 1) % fixtures.users.length];
  const url = `${WS_URL}/socket.io/?EIO=4&transport=websocket`;

  const pendingAcks = new Map();
  let ackCounter = 1;
  let joined = false;

  const res = ws.connect(url, {}, function (socket) {
    socket.on('message', function (raw) {
      if (raw === '2') {
        socket.send('3');
        return;
      }

      if (raw.startsWith('0')) {
        // Engine.IO OPEN -> send Socket.IO CONNECT with JWT
        socket.send(`40${JSON.stringify({ token: user.token })}`);
        return;
      }

      if (raw.startsWith('40')) {
        // Connected to Socket.IO -> join user's assigned channel
        const id = ackCounter++;
        socket.send(
          `42${id}${JSON.stringify(['channel:join', { channelId: user.channelId || fixtures.channelId }])}`,
        );
        return;
      }

      if (raw.startsWith('43')) {
        // Socket.IO ACK frame: 43<ackId>[payload]
        const idx = raw.indexOf('[');
        if (idx !== -1) {
          const idStr = raw.slice(2, idx);
          if (idStr === '1') {
            joined = true;
            joinSuccess.add(1);
            return;
          }
          const sentAt = pendingAcks.get(Number(idStr));
          if (sentAt) {
            ackLatency.add(Date.now() - sentAt);
            pendingAcks.delete(Number(idStr));
          }
        }
        return;
      }

      if (raw.startsWith('42')) {
        const idx = raw.indexOf('[');
        if (idx === -1) return;
        try {
          const [eventName, payload] = JSON.parse(raw.slice(idx));
          if (eventName === 'message:new' && payload && payload.authorId !== user.userId) {
            messagesDelivered.add(1);
            const marker = payload.content && payload.content.match(/ts:(\d+)/);
            if (marker) {
              const delta = Math.max(0, Date.now() - Number(marker[1]));
              e2eDeliveryLatency.add(delta);
            }
          }
        } catch {
          // ignore
        }
      }
    });

    socket.on('error', function () {
      wsErrorRate.add(1);
    });

    // Send a message every 2 to 5 seconds during a ~45s connection window
    socket.setTimeout(function () {
      socket.close();
    }, 45000);

    function scheduleSend() {
      const intervalMs = 2000 + Math.floor(Math.random() * 3000);
      socket.setTimeout(function () {
        if (joined) {
          const id = ackCounter++;
          const now = Date.now();
          pendingAcks.set(id, now);
          const frame = `42${id}${JSON.stringify([
            'message:send',
            {
              channelId: user.channelId || fixtures.channelId,
              clientMessageId: uuidv4(),
              content: `k6-msg vu:${__VU} ts:${now}`,
            },
          ])}`;
          socket.send(frame);
          messagesSent.add(1);
          wsErrorRate.add(0);
        }
        scheduleSend();
      }, intervalMs);
    }

    scheduleSend();
  });

  check(res, { 'WS status 101': (r) => r && r.status === 101 });
  if (!res || res.status !== 101) {
    wsErrorRate.add(1);
  }
  sleep(1);
}
