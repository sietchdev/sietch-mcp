/** Sends sign-in codes. Swap ConsoleMailer for a real provider in production. */
export interface Mailer {
  sendLoginCode(to: string, code: string): Promise<void>;
}

/** Development: prints the code to the server log. */
export class ConsoleMailer implements Mailer {
  async sendLoginCode(to: string, code: string): Promise<void> {
    console.log(`[mail] sign-in code for ${to}: ${code}`);
  }
}

/**
 * Posts {to, subject, text} as JSON to a URL you control (a small function that
 * calls Resend, Postmark, SES...). Keeps provider keys out of this process.
 */
export class WebhookMailer implements Mailer {
  constructor(private readonly url: string, private readonly secret?: string) {}
  async sendLoginCode(to: string, code: string): Promise<void> {
    const r = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(this.secret ? { Authorization: `Bearer ${this.secret}` } : {}) },
      body: JSON.stringify({ to, subject: `Your sign-in code: ${code}`, text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this email.` }),
    });
    if (!r.ok) throw new Error(`mail webhook answered ${r.status}`);
  }
}

/** Test helper: keeps the last code per address. */
export class MemoryMailer implements Mailer {
  readonly codes = new Map<string, string>();
  async sendLoginCode(to: string, code: string): Promise<void> {
    this.codes.set(to, code);
  }
}
