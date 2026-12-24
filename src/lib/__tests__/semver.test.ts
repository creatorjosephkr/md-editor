import { describe, expect, it } from 'vitest';
import { isNewerVersion } from '../semver';

describe('isNewerVersion', () => {
  it('detects newer major, minor, and patch versions', () => {
    expect(isNewerVersion('v1.2.1', '1.2.0')).toBe(true);
    expect(isNewerVersion('v1.10.0', '1.2.0')).toBe(true);
    expect(isNewerVersion('2.0.0', '1.9.9')).toBe(true);
  });

  it('returns false when versions are equal or older', () => {
    expect(isNewerVersion('v1.2.0', '1.2.0')).toBe(false);
    expect(isNewerVersion('v1.1.9', '1.2.0')).toBe(false);
    expect(isNewerVersion('1.0.0', '1.2.0')).toBe(false);
  });

  it('returns false for invalid version strings', () => {
    expect(isNewerVersion('invalid', '1.2.0')).toBe(false);
    expect(isNewerVersion('1.2.0', 'bad')).toBe(false);
  });
});
