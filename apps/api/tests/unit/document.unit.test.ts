import * as Y from 'yjs';
import { applySnapshotRestoreToDoc } from '../../src/services/documentService';

describe('Document CRDT unit tests', () => {
  it('merges concurrent Yjs edits from two offline clients without overwriting', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    docA.getText('content').insert(0, 'Hello ');
    docB.getText('content').insert(0, 'Syncroom');

    const updateA = Y.encodeStateAsUpdate(docA);
    const updateB = Y.encodeStateAsUpdate(docB);

    Y.applyUpdate(docA, updateB);
    Y.applyUpdate(docB, updateA);

    const textA = docA.getText('content').toString();
    const textB = docB.getText('content').toString();

    expect(textA).toBe(textB);
    expect(textA).toContain('Hello ');
    expect(textA).toContain('Syncroom');

    docA.destroy();
    docB.destroy();
  });

  it('restores a named snapshot via forward CRDT delta', () => {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, 'v1 initial spec');
    const v1Snapshot = Y.encodeStateAsUpdate(doc);

    doc.getText('content').insert(15, ' — later experimental edit');
    expect(doc.getText('content').toString()).toContain('experimental');

    const restoreDelta = applySnapshotRestoreToDoc(doc, v1Snapshot);
    expect(restoreDelta).toBeTruthy();
    expect(doc.getText('content').toString()).toBe('v1 initial spec');
    doc.destroy();
  });
});
