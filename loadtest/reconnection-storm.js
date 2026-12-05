import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const fixtures = JSON.parse(open('./fixtures.json'));
const WS_URL = __ENV.WS_URL || 'ws://localhost:8080';

const backfillDuration = new Trend('ws_backfill_duration_ms', true);
const reconnectCount = new Counter('ws_reconnect_success');

export const options = {
  scenarios: {
    storm: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 150 },
        { duration: '15s', target: 150 },
        { duration: '5s', target: 0 },
      ],
    },
  },
};

export default function () {
  const user = fixtures.users[(__VU - 1) % fixtures.users.length];
  const url = `${WS_URL}/socket.io/?EIO=4&transport=websocket`;

  const res = ws.connect(url, {}, function (socket) {
    let backfillSentAt = 0;

    socket.on('message', function (raw) {
      if (raw === '2') {
        socket.send('3');
        return;
      }
      if (raw.startsWith('0')) {
        socket.send(`40${JSON.stringify({ token: user.token })}`);
        return;
      }
      if (raw.startsWith('40')) {
        backfillSentAt = Date.now();
        socket.send(
          `421${JSON.stringify([
            'backfill:request',
            { channels: [{ channelId: fixtures.channelId, lastSeenSeq: 0 }] },
          ])}`,
        );
        return;
      }
      if (raw.startsWith('431')) {
        if (backfillSentAt > 0) {
          backfillDuration.add(Date.now() - backfillSentAt);
          reconnectCount.add(1);
        }
        socket.close();
      }
    });

    socket.setTimeout(() => socket.close(), 5000);
  });

  check(res, { 'reconnect 101': (r) => r && r.status === 101 });
  sleep(0.5);
}
