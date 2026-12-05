import * as Y from 'yjs';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { assertWorkspaceMember } from '../middleware/rbac';
import { assertChannelAccess } from './messageService';

export async function assertDocumentAccess(userId: string, documentId: string) {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
  });
  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const membership = await assertWorkspaceMember(userId, doc.workspaceId, 'MEMBER');
  if (doc.channelId) {
    await assertChannelAccess(userId, doc.channelId);
  }

  return { doc, workspaceRole: membership.role };
}

export async function loadHydratedYDoc(documentId: string): Promise<Y.Doc> {
  const docRecord = await prisma.document.findUnique({
    where: { id: documentId },
    include: {
      updates: {
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!docRecord) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const ydoc = new Y.Doc();
  if (docRecord.content && docRecord.content.length > 0) {
    Y.applyUpdate(ydoc, new Uint8Array(docRecord.content));
  }
  for (const upd of docRecord.updates) {
    Y.applyUpdate(ydoc, new Uint8Array(upd.update));
  }

  return ydoc;
}

export async function persistDocumentUpdate(documentId: string, update: Uint8Array): Promise<void> {
  await prisma.documentUpdate.create({
    data: {
      documentId,
      update: Buffer.from(update),
    },
  });
}

export async function compactDocumentSnapshot(documentId: string): Promise<Uint8Array> {
  return prisma.$transaction(async (tx) => {
    const docRecord = await tx.document.findUnique({
      where: { id: documentId },
      include: {
        updates: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!docRecord) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    const parts: Uint8Array[] = [];
    if (docRecord.content && docRecord.content.length > 0) {
      parts.push(new Uint8Array(docRecord.content));
    }
    for (const u of docRecord.updates) {
      parts.push(new Uint8Array(u.update));
    }

    const merged = parts.length > 0 ? Y.mergeUpdates(parts) : Y.encodeStateAsUpdate(new Y.Doc());

    await tx.document.update({
      where: { id: documentId },
      data: { content: Buffer.from(merged) },
    });

    if (docRecord.updates.length > 0) {
      await tx.documentUpdate.deleteMany({
        where: {
          id: { in: docRecord.updates.map((u) => u.id) },
        },
      });
    }

    return merged;
  });
}

function cloneYXmlNode(node: Y.XmlElement | Y.XmlText | Y.XmlHook): Y.XmlElement | Y.XmlText {
  if (node instanceof Y.XmlText) {
    const copy = new Y.XmlText();
    const delta = node.toDelta();
    if (Array.isArray(delta) && delta.length > 0) {
      copy.applyDelta(delta);
    }
    return copy;
  }

  if (node instanceof Y.XmlElement) {
    const copy = new Y.XmlElement(node.nodeName);
    const attrs = node.getAttributes();
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined) {
        copy.setAttribute(k, v);
      }
    }
    const children = node.toArray().map((child) => cloneYXmlNode(child));
    if (children.length > 0) {
      copy.insert(0, children);
    }
    return copy;
  }

  return new Y.XmlText();
}

export function applySnapshotRestoreToDoc(liveDoc: Y.Doc, snapshotBytes: Uint8Array): Uint8Array | null {
  const targetDoc = new Y.Doc();
  Y.applyUpdate(targetDoc, snapshotBytes);

  let producedUpdate: Uint8Array | null = null;
  const listener = (upd: Uint8Array) => {
    producedUpdate = producedUpdate ? Y.mergeUpdates([producedUpdate, upd]) : upd;
  };
  liveDoc.on('update', listener);

  liveDoc.transact(() => {
    // Restore Tiptap XmlFragment('default')
    const liveFrag = liveDoc.getXmlFragment('default');
    const targetFrag = targetDoc.getXmlFragment('default');
    if (liveFrag.length > 0) {
      liveFrag.delete(0, liveFrag.length);
    }
    if (targetFrag.length > 0) {
      const cloned = targetFrag.toArray().map((c) => cloneYXmlNode(c));
      liveFrag.insert(0, cloned);
    }

    // Restore plain Y.Text('content') if used
    const liveText = liveDoc.getText('content');
    const targetText = targetDoc.getText('content');
    if (liveText.length > 0) {
      liveText.delete(0, liveText.length);
    }
    if (targetText.length > 0) {
      liveText.insert(0, targetText.toString());
    }
  }, 'version-restore');

  liveDoc.off('update', listener);
  targetDoc.destroy();
  return producedUpdate;
}
