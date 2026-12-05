import { getRoleRank, hasMinimumRole } from '../../src/middleware/rbac';

describe('RBAC unit tests', () => {
  it('enforces OWNER > ADMIN > MEMBER hierarchy', () => {
    expect(getRoleRank('OWNER')).toBeGreaterThan(getRoleRank('ADMIN'));
    expect(getRoleRank('ADMIN')).toBeGreaterThan(getRoleRank('MEMBER'));

    expect(hasMinimumRole('OWNER', 'OWNER')).toBe(true);
    expect(hasMinimumRole('OWNER', 'ADMIN')).toBe(true);
    expect(hasMinimumRole('OWNER', 'MEMBER')).toBe(true);

    expect(hasMinimumRole('ADMIN', 'OWNER')).toBe(false);
    expect(hasMinimumRole('ADMIN', 'ADMIN')).toBe(true);
    expect(hasMinimumRole('ADMIN', 'MEMBER')).toBe(true);

    expect(hasMinimumRole('MEMBER', 'OWNER')).toBe(false);
    expect(hasMinimumRole('MEMBER', 'ADMIN')).toBe(false);
    expect(hasMinimumRole('MEMBER', 'MEMBER')).toBe(true);
  });
});
