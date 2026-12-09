export class UserResolver {
  private cache = new Map<string, string>();
  private client: any;

  constructor(client: any) {
    this.client = client;
  }

  async resolve(slackUserId: string): Promise<string> {
    const cached = this.cache.get(slackUserId);
    if (cached) return cached;

    const result = await this.client.users.info({ user: slackUserId });
    if (!result.ok) {
      throw new Error(result.error || `Failed to resolve user ${slackUserId}`);
    }

    const email = result.user?.profile?.email;
    if (!email) {
      throw new Error(`No email found for Slack user ${slackUserId}`);
    }

    this.cache.set(slackUserId, email);
    return email;
  }
}
