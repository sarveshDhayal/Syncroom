import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';

describe('Kanban tasks integration tests', () => {
  const app = createApp();
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];

  afterAll(async () => {
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    }
    await prisma.$disconnect();
    await redis.quit();
  });

  it('creates task, enforces workspace isolation, updates status, adds comment, and logs activity', async () => {
    const emailA = `task-a-${Date.now()}@syncroom.dev`;
    const emailOut = `task-out-${Date.now()}@syncroom.dev`;
    createdEmails.push(emailA, emailOut);

    const regA = await request(app).post('/api/auth/register').send({
      email: emailA,
      name: 'Task Owner',
      password: 'Password123!',
    });
    const regOut = await request(app).post('/api/auth/register').send({
      email: emailOut,
      name: 'Outsider',
      password: 'Password123!',
    });

    const tokenA = regA.body.accessToken as string;
    const tokenOut = regOut.body.accessToken as string;

    const wsRes = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Kanban Workspace' });
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const createRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/tasks`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Ship v1.0', priority: 'HIGH', assigneeId: regA.body.user.id });
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.task.id as string;

    // Outsider cannot read or update task
    const outRead = await request(app)
      .get(`/api/tasks/${taskId}`)
      .set('Authorization', `Bearer ${tokenOut}`);
    expect(outRead.status).toBe(403);

    const patchRes = await request(app)
      .patch(`/api/tasks/${taskId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'DONE' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.task.status).toBe('DONE');

    const commentRes = await request(app)
      .post(`/api/tasks/${taskId}/comments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ content: 'Verified in production build.' });
    expect(commentRes.status).toBe(201);

    const detailRes = await request(app)
      .get(`/api/tasks/${taskId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.task.comments.length).toBe(1);
    expect(detailRes.body.task.activities.length).toBeGreaterThanOrEqual(3);
  });
});
