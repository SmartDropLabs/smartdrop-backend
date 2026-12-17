'use strict';

const mfa = require('../src/middleware/mfa');

describe('Issue #831: mfa backup codes are hashed at rest', () => {
  it('does not store plaintext codes in userBackupCodes', () => {
    const userId = 'user_test_mfa_hash_1';
    const codes = mfa.generateBackupCodes(userId, 5);

    const stored = mfa.userBackupCodes.get(userId);
    expect(stored).toBeDefined();
    for (const code of codes) {
      expect(stored.has(code)).toBe(false);
    }
  });

  it('still validates and consumes a code generated for the user', async () => {
    const userId = 'user_test_mfa_hash_2';
    const [firstCode] = mfa.generateBackupCodes(userId, 3);

    await expect(mfa.useBackupCode(userId, firstCode)).resolves.toBe(true);
    await expect(mfa.useBackupCode(userId, firstCode)).rejects.toThrow(/already used/i);
  });
});
