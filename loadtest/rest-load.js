import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const fixtures = JSON.parse(open('./fixtures.json'));
const BASE_URL = __ENV.API_URL || 'http://localhost:8080';

const errorRate = new Rate('rest_errors');

export const options = {
  stages: [
    { duration: '10s', target: 50 },
    { duration: '20s', target: 100 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    rest_errors: ['rate<0.05'],
    http_req_duration: ['p(95)<500'],
  },
};

export default function () {
  const user = fixtures.users[(__VU - 1) % fixtures.users.length];
  const headers = { Authorization: `Bearer ${user.token}` };

  const wsRes = http.get(`${BASE_URL}/api/workspaces`, { headers });
  const chRes = http.get(`${BASE_URL}/api/workspaces/${fixtures.workspaceId}/channels`, { headers });
  const msgRes = http.get(`${BASE_URL}/api/channels/${fixtures.channelId}/messages?limit=30`, {
    headers,
  });

  const ok = check(wsRes, { 'workspaces 200': (r) => r.status === 200 }) &&
    check(chRes, { 'channels 200': (r) => r.status === 200 }) &&
    check(msgRes, { 'messages 200': (r) => r.status === 200 });

  errorRate.add(!ok);
  sleep(1);
}
