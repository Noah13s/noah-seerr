export function isProfileAvatar(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\/profile-avatars\/preset-(?:0[1-9]|1[0-6])\.svg$/.test(value)
  );
}
