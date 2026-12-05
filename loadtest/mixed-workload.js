import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';

const fixtures = JSON.parse(open('./fixtures.json'));
const BASE_URL = __ENV.API_URL || 'http://localhost:8080';
const WS_URL = __ENV.WS_URL || 'ws://localhost:8080';

export const options = {
  stages: [
    { duration: '10s', target: 80 },
    { duration: '20s', target: 80 },
    { duration: '5s', target: 0 },
  ],
};

export default function () {
  const user = fixtures.users[(__VU - 1) % fixtures.users.length];
  const headers = { Authorization: `Bearer ${user.token}` };

  const searchRes = http.get(
    `${BASE_URL}/api/messages/search?workspaceId=${fixtures.workspaceId}&q=k6-msg`,
    { headers },
  );
  check(searchRes, { 'search 200': (r) => r.status === 200 });

  const wsRes = ws.connect(`${WS_URL}/socket.io/?EIO=4&transport=websocket`, {}, (socket) => {
    socket.on('message', (raw) => {
      if (raw === '2') socket.send('3');
      if (raw.startsWith('0')) socket.send(`40${JSON.stringify({ token: user.token })}`);
      if (raw.startsWith('40')) {
        socket.send(`42${JSON.stringify(['channel:join', { channelId: fixtures.channelId }])}`);
      }
    });
    socket.setTimeout(() => socket.close(), 3000);
  });
  check(wsRes, { 'ws 101': (r) => r && r.status === 101 });
  sleep(1);
}
