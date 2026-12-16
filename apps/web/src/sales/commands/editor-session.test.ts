import assert from 'node:assert/strict';
import test from 'node:test';
import { entityId } from '../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../authentication/contracts.ts';
import { ReadScope } from '../../loading/read-scope.ts';
import { SalesEditorSession } from './editor-session.ts';
import { detail as sampleDetail, result as sampleResult, uuid } from './fixtures.test-support.ts';
import type { SalesCommandClient, SalesCommandDto } from './contracts.ts';

function makePrincipal(overrides: Partial<AuthenticationPrincipal> = {}): AuthenticationPrincipal {
  return {
    accountId: entityId('account', uuid(401)),
    staffId: entityId('staff', uuid(501)),
    loginName: '13800138000',
    staffName: '营业员甲',
    role: 'SALESPERSON',
    roles: ['SALESPERSON'],
    hallId: entityId('hall', uuid(20)),
    authVersion: 1,
    ...overrides,
  };
}

function makeHarness(
  principal: AuthenticationPrincipal,
  docOverrides: Partial<ReturnType<typeof sampleDetail>['document']['header']> = {},
) {
  const executed: SalesCommandDto[] = [];
  const doc = sampleDetail('DRAFT', 1);
  const patched = {
    ...doc,
    document: {
      ...doc.document,
      header: {
        ...doc.document.header,
        hallId: entityId('hall', uuid(20)),
        createdByAccountId: principal.accountId,
        ...docOverrides,
      },
    },
  };
  const scope = new ReadScope(
    { accountId: principal.accountId, sessionRevision: '1', permissionRevision: '1' },
    'test-sales-editor-session',
    null,
    () => {},
  );
  let keySeq = 0;
  const client: SalesCommandClient = {
    async execute(command) {
      executed.push(command);
      return sampleResult(command);
    },
    async receipt() {
      throw new Error('unexpected receipt lookup');
    },
  };
  const editor = new SalesEditorSession({
    scope,
    principal,
    client,
    reader: { async readDetail() { return patched; } },
    newRequestKey: () => `rk-${++keySeq}`,
    onAccessFailure() {},
    documentListProfile: 'source-confirmed-ordinary-documents-v1',
  });
  return { editor, executed, doc: patched, dispose: () => scope.dispose() };
}

test('SalesEditorSession allows SALESPERSON to submit APPROVE for own draft, same-hall colleague draft, and own cross-hall draft', async () => {
  const principal = makePrincipal();

  // 1. Own same-hall draft
  {
    const h = makeHarness(principal);
    assert.equal(await h.editor.openExisting(h.doc.document.header.id), true);
    assert.equal(h.editor.actionAllowed('APPROVE'), true);
    assert.equal(h.editor.actionAllowed('UNAPPROVE'), false);
    assert.equal(await h.editor.submit('APPROVE'), true);
    assert.equal(h.executed.length, 1);
    assert.equal(h.executed[0]!.action, 'APPROVE');
    h.dispose();
  }

  // 2. Same-hall colleague draft: APPROVE allowed, SAVE/VOID/UNAPPROVE denied
  {
    const h = makeHarness(principal, { createdByAccountId: entityId('account', uuid(499)) });
    assert.equal(await h.editor.openExisting(h.doc.document.header.id), true);
    assert.equal(h.editor.actionAllowed('APPROVE'), true);
    assert.equal(h.editor.actionAllowed('SAVE'), false);
    assert.equal(h.editor.actionAllowed('VOID'), false);
    assert.equal(h.editor.actionAllowed('UNAPPROVE'), false);
    assert.equal(await h.editor.submit('VOID'), false);
    assert.equal(h.executed.length, 0);
    assert.ok(h.editor.getSnapshot().notice);
    assert.equal(await h.editor.submit('APPROVE'), true);
    assert.equal(h.executed.length, 1);
    assert.equal(h.executed[0]!.action, 'APPROVE');
    h.dispose();
  }

  // 3. Own cross-hall draft: APPROVE allowed
  {
    const h = makeHarness(principal, { hallId: entityId('hall', uuid(99)) });
    assert.equal(await h.editor.openExisting(h.doc.document.header.id), true);
    assert.equal(h.editor.actionAllowed('APPROVE'), true);
    assert.equal(await h.editor.submit('APPROVE'), true);
    assert.equal(h.executed.length, 1);
    h.dispose();
  }

  // 4. Colleague cross-hall draft: APPROVE denied with visible notice (never silent)
  {
    const h = makeHarness(principal, {
      hallId: entityId('hall', uuid(99)),
      createdByAccountId: entityId('account', uuid(499)),
    });
    assert.equal(await h.editor.openExisting(h.doc.document.header.id), true);
    assert.equal(h.editor.actionAllowed('APPROVE'), false);
    assert.equal(await h.editor.submit('APPROVE'), false);
    assert.equal(h.executed.length, 0);
    assert.match(h.editor.getSnapshot().notice ?? '', /无权/);
    h.dispose();
  }
});
