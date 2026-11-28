/**
 * Phase 0 Security Rules Test Specification for Stride.
 * Verifies all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read of Resume',
    operation: 'get',
    path: '/users/alice/resumes/resume_1',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User PII Snooping',
    operation: 'get',
    path: '/users/alice',
    auth: { uid: 'bob', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write',
    operation: 'create',
    path: '/users/bob/notes/note_1',
    auth: { uid: 'bob', email_verified: false },
    payload: { ownerId: 'bob', title: 'Test', body: 'Hello', category: 'Interview Prep', pinned: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Identity Spoofing on Create',
    operation: 'create',
    path: '/users/alice/applications/app_1',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'bob', roleTitle: 'SDE', company: 'Acme', status: 'saved' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Ghost Field Injection',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: true },
    payload: { uid: 'alice', displayName: 'Alice', email: 'alice@example.com', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client Timestamp Forgery',
    operation: 'create',
    path: '/users/alice/notes/note_2',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'alice', title: 'Backdated', body: 'Body', category: 'Networking', pinned: false, createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID Poisoning with Invalid Characters',
    operation: 'create',
    path: '/users/alice/notes/bad..id$%',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'alice', title: 'Bad ID', body: 'Body', category: 'Networking', pinned: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Denial-of-Wallet String Overflow',
    operation: 'create',
    path: '/users/alice/notes/note_big',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'alice', title: 'Huge', body: 'x'.repeat(9000), category: 'Networking', pinned: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Array Bomb Exceeding Size Cap',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: true },
    payload: { uid: 'alice', displayName: 'Alice', email: 'alice@example.com', skills: Array(60).fill('JS') },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable ownerId Mutation on Update',
    operation: 'update',
    path: '/users/alice/applications/app_1',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'charlie', status: 'applied' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Invalid Enum Value Poisoning on Update',
    operation: 'update',
    path: '/users/alice/applications/app_1',
    auth: { uid: 'alice', email_verified: true },
    payload: { status: 'hacked_status' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Terminal State Core Field Tampering',
    operation: 'update',
    path: '/users/alice/applications/app_terminal',
    auth: { uid: 'alice', email_verified: true },
    payload: { roleTitle: 'CEO', company: 'Tampered Corp' },
    expected: 'PERMISSION_DENIED',
  },
];
