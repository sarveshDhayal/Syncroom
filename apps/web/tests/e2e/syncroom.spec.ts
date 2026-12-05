import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';

test.describe('Syncroom End-to-End Collaboration Suite', () => {
  test('full 2-user flow: auth, workspace invite, real-time chat, offline queue, Yjs notes, Kanban, and RBAC isolation', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextOut = await browser.newContext();

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageOut = await contextOut.newPage();

    const ts = Date.now();
    const emailA = `e2e-alice-${ts}@syncroom.dev`;
    const emailB = `e2e-bob-${ts}@syncroom.dev`;
    const emailOut = `e2e-outsider-${ts}@syncroom.dev`;
    const password = 'Password123!';

    try {
      // 1. Register Alice, Bob, and Outsider
      await pageA.goto('/register');
      await pageA.fill('#name', 'Alice E2E');
      await pageA.fill('#email', emailA);
      await pageA.fill('#password', password);
      await pageA.click('button[type="submit"]');
      await pageA.waitForURL('**/app**');

      await pageB.goto('/register');
      await pageB.fill('#name', 'Bob E2E');
      await pageB.fill('#email', emailB);
      await pageB.fill('#password', password);
      await pageB.click('button[type="submit"]');
      await pageB.waitForURL('**/app**');

      await pageOut.goto('/register');
      await pageOut.fill('#name', 'Outsider E2E');
      await pageOut.fill('#email', emailOut);
      await pageOut.fill('#password', password);
      await pageOut.click('button[type="submit"]');
      await pageOut.waitForURL('**/app**');

      // 2. Alice creates a workspace
      await pageA.fill('input[placeholder*="Core Infrastructure"]', 'E2E Engineering');
      await pageA.click('button:has-text("Create")');
      await pageA.waitForURL(/\/app\/[0-9a-f-]+$/);
      const workspaceId = pageA.url().split('/app/')[1]!;

      // 3. Unauthorized outsider blocked from Alice's workspace API & Ops
      const outStatus = await pageOut.evaluate(
        async ({ apiUrl, wsId }) => {
          const r = await fetch(`${apiUrl}/api/auth/refresh`, {
            method: 'POST',
            credentials: 'include',
          });
          const { accessToken } = await r.json();
          const wsCheck = await fetch(`${apiUrl}/api/workspaces/${wsId}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          return wsCheck.status;
        },
        { apiUrl: API_URL, wsId: workspaceId },
      );
      expect(outStatus).toBe(403);

      await pageB.goto('/ops');
      await expect(pageB.locator('text=Admin Access Required')).toBeVisible();

      // 4. Alice generates an expiring invite link & Bob accepts it
      await pageA.goto(`/app/${workspaceId}/members`);
      await pageA.click('button:has-text("Generate Expiring Invite Link")');
      const inviteCodeEl = pageA.locator('code').first();
      await expect(inviteCodeEl).toBeVisible();
      const inviteUrl = (await inviteCodeEl.innerText()).trim();

      await pageB.goto(inviteUrl);
      await pageB.click('button:has-text("Accept & Join")');
      await pageB.waitForURL(new RegExp(`/app/${workspaceId}`));

      // 5. Both navigate to #general channel
      await pageA.click('a:has-text("general")');
      await pageA.waitForURL(/\/channels\/[0-9a-f-]+$/);
      const channelUrl = pageA.url();
      const channelId = channelUrl.split('/channels/')[1]!;

      await pageB.goto(channelUrl);
      await expect(pageA.getByText(/^connected$/i)).toBeVisible();
      await expect(pageB.getByText(/^connected$/i)).toBeVisible();

      // 6. Alice sends a message -> Bob receives without refresh
      const msg1 = `Hello Bob from Alice ${ts}`;
      await pageA.fill('input[placeholder*="Write a message"]', msg1);
      await pageA.press('input[placeholder*="Write a message"]', 'Enter');

      await expect(pageB.locator(`text=${msg1}`)).toBeVisible();

      // 7. Bob replies -> Alice sees reply
      const msg2 = `Loud and clear Alice ${ts}`;
      await pageB.fill('input[placeholder*="Write a message"]', msg2);
      await pageB.press('input[placeholder*="Write a message"]', 'Enter');
      await expect(pageA.locator(`text=${msg2}`)).toBeVisible();

      // 8. Duplicate clientMessageId submission ignored safely
      const dupResult = await pageA.evaluate(
        async ({ apiUrl, chId, dupId }) => {
          const r = await fetch(`${apiUrl}/api/auth/refresh`, {
            method: 'POST',
            credentials: 'include',
          });
          const { accessToken } = await r.json();
          const first = await fetch(`${apiUrl}/api/channels/${chId}/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              channelId: chId,
              clientMessageId: dupId,
              content: 'Idempotent E2E payload',
            }),
          }).then((x) => x.json());

          const second = await fetch(`${apiUrl}/api/channels/${chId}/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              channelId: chId,
              clientMessageId: dupId,
              content: 'Idempotent E2E payload',
            }),
          }).then((x) => x.json());

          return {
            seq1: first.message.seq,
            seq2: second.message.seq,
            duplicate: second.duplicate,
          };
        },
        { apiUrl: API_URL, chId: channelId, dupId: randomUUID() },
      );
      expect(dupResult.seq1).toBe(dupResult.seq2);
      expect(dupResult.duplicate).toBe(true);

      // 9. Browser refresh preserves messages
      await pageB.reload();
      await expect(pageB.locator(`text=${msg1}`)).toBeVisible();
      await expect(pageB.locator(`text=${msg2}`)).toBeVisible();

      // 10. Network interruption + offline queue flush
      await contextB.setOffline(true);
      const offlineMsg = `Offline queued message ${ts}`;
      await pageB.fill('input[placeholder*="Write a message"], input[placeholder*="Offline"]', offlineMsg);
      await pageB.press('input[placeholder*="Write a message"], input[placeholder*="Offline"]', 'Enter');
      await expect(pageB.locator('text=Queued (offline)')).toBeVisible();

      await contextB.setOffline(false);
      await expect(pageA.locator(`text=${offlineMsg}`)).toBeVisible({ timeout: 20_000 });

      // 11. Collaborative Notes (Yjs CRDT) across Alice and Bob
      await pageA.goto(`/app/${workspaceId}/notes`);
      await pageA.fill('input[placeholder*="engineering spec"]', `RFC ${ts}`);
      await pageA.click('button:has-text("New Note")');
      await pageA.waitForURL(/\/notes\/[0-9a-f-]+$/);
      const noteUrl = pageA.url();

      await pageB.goto(noteUrl);
      await expect(pageA.locator('text=CRDT Synced')).toBeVisible();
      await expect(pageB.locator('text=CRDT Synced')).toBeVisible();

      const editorA = pageA.locator('.ProseMirror');
      await editorA.click();
      await pageA.keyboard.type('Synced CRDT note paragraph');
      await expect(pageB.locator('.ProseMirror')).toContainText('Synced CRDT note paragraph');

      // 12. Kanban: Alice creates a task, Bob moves it to DONE
      await pageA.goto(`/app/${workspaceId}/tasks`);
      await pageA.click('button:has-text("New Task")');
      await pageA.fill('input[placeholder="Task title"]', `Verify E2E Task ${ts}`);
      await pageA.click('button:has-text("Create Task")');
      await expect(pageA.locator(`text=Verify E2E Task ${ts}`)).toBeVisible();

      await pageB.goto(`/app/${workspaceId}/tasks`);
      await pageB.click(`text=Verify E2E Task ${ts}`);
      await pageB.selectOption('select[aria-label="Task status"]', 'DONE');
      await pageB.reload();
      const doneCol = pageB.locator('div', { has: pageB.locator('span:text-is("Done")') }).filter({
        hasText: `Verify E2E Task ${ts}`,
      });
      await expect(doneCol.first()).toBeVisible();
    } finally {
      await contextA.close();
      await contextB.close();
      await contextOut.close();
    }
  });
});
