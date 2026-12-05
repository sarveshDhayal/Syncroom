import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';

describe('Workspaces, Invites, RBAC & Audit Log integration tests', () => {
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

  async function registerUser(prefix: string) {
    const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@syncroom.dev`;
    createdEmails.push(email);
    const res = await request(app).post('/api/auth/register').send({
      email,
      name: prefix,
      password: 'Password123!',
    });
    expect(res.status).toBe(201);
    return {
      user: res.body.user as { id: string; email: string; name: string },
      token: res.body.accessToken as string,
    };
  }

  it('creates workspace, invites user, enforces RBAC, promotes/demotes, removes member, and logs audit events', async () => {
    const owner = await registerUser('ws-owner');
    const member = await registerUser('ws-member');
    const outsider = await registerUser('ws-outsider');

    // Owner creates workspace
    const wsRes = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Platform Core' });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    // Outsider cannot read workspace
    const outsiderRead = await request(app)
      .get(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${outsider.token}`);
    expect(outsiderRead.status).toBe(403);

    // Owner creates expiring invite
    const invRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ role: 'MEMBER', expiresInHours: 12, maxUses: 5 });
    expect(invRes.status).toBe(201);
    const inviteToken = invRes.body.invite.token as string;

    // Preview & accept invite as member
    const previewRes = await request(app)
      .get(`/api/workspaces/invites/${inviteToken}`)
      .set('Authorization', `Bearer ${member.token}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.invite.valid).toBe(true);

    const acceptRes = await request(app)
      .post(`/api/workspaces/invites/${inviteToken}/accept`)
      .set('Authorization', `Bearer ${member.token}`);
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.workspace.role).toBe('MEMBER');

    // Member cannot create invite or update workspace settings
    const memberCreateInv = await request(app)
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ role: 'MEMBER' });
    expect(memberCreateInv.status).toBe(403);

    const memberPatchWs = await request(app)
      .patch(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ name: 'Hacked' });
    expect(memberPatchWs.status).toBe(403);

    // Owner promotes member to ADMIN
    const roleRes = await request(app)
      .patch(`/api/workspaces/${workspaceId}/members/${member.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ role: 'ADMIN' });
    expect(roleRes.status).toBe(200);
    expect(roleRes.body.member.role).toBe('ADMIN');

    // Promoted ADMIN can now update workspace name
    const adminPatchWs = await request(app)
      .patch(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ name: 'Platform Core v2' });
    expect(adminPatchWs.status).toBe(200);
    expect(adminPatchWs.body.workspace.name).toBe('Platform Core v2');

    // Owner removes member
    const removeRes = await request(app)
      .delete(`/api/workspaces/${workspaceId}/members/${member.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(removeRes.status).toBe(200);

    // Removed member can no longer access workspace
    const removedAccess = await request(app)
      .get(`/api/workspaces/${workspaceId}`)
      .set('Authorization', `Bearer ${member.token}`);
    expect(removedAccess.status).toBe(403);

    // Owner cannot remove self as last owner
    const removeLastOwner = await request(app)
      .delete(`/api/workspaces/${workspaceId}/members/${owner.user.id}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(removeLastOwner.status).toBe(400);
    expect(removeLastOwner.body.error.code).toBe('LAST_OWNER');

    // Audit log contains workspace actions
    const auditRes = await request(app)
      .get(`/api/workspaces/${workspaceId}/audit-logs`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(auditRes.status).toBe(200);
    const actions = (auditRes.body.auditLogs as Array<{ action: string }>).map((l) => l.action);
    expect(actions).toContain('workspace.created');
    expect(actions).toContain('workspace.invite_accepted');
    expect(actions).toContain('workspace.role_changed');
    expect(actions).toContain('workspace.member_removed');
  });
});
