export function validateServiceKey(
  authHeader: string | undefined,
  expectedKey: string
): boolean {
  if (!authHeader) return false;
  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") return false;
  return parts[1] === expectedKey;
}

export function extractOnBehalfOf(
  header: string | undefined
): string | null {
  if (!header || header.trim() === "") return null;
  return header.trim();
}
