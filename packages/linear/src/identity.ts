export async function resolveLinearUserEmail(
  linearClient: any,
  userId: string
): Promise<string> {
  const user = await linearClient.user(userId);
  if (!user?.email) {
    throw new Error(`No email found for Linear user ${userId}`);
  }
  return user.email;
}
