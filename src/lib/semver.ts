function parseSemverParts(version: string): [number, number, number] | null {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.');
  if (parts.length === 0 || parts.length > 3) return null;

  const nums = [0, 0, 0];
  for (let i = 0; i < parts.length; i += 1) {
    if (!/^\d+$/.test(parts[i])) return null;
    nums[i] = Number.parseInt(parts[i], 10);
  }
  return [nums[0], nums[1], nums[2]];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemverParts(latest);
  const b = parseSemverParts(current);
  if (!a || !b) return false;

  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}
