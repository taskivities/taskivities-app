// Invite emails, sent through the SleekSky platform (POST https://sky/api/app/mail/send, "email.transactional" in
// sleeksky.json). They go out from the platform's noreply address with the admin's name, and replies go to the admin.
// Off the platform there's nothing to send them with: the admin shares the sign-in link instead.
import type { Env } from './lib';
import { inviteText, type InviteInfo } from './invite-mail';
import { controllerFetch, onPlatform } from './platform';

export type SendStatus = 'sent' | 'not_connected' | 'failed';
export interface SendResult {
  status: SendStatus;
  sent: string[];
  failed: string[];
  /** Why some weren't sent, for the admin. */
  reason?: string;
}

/** Invite emails can be sent here. */
export const invitesOn = (env: Env) => onPlatform(env);

/** Emails each person an invite from the admin (by name; replies go to them). Never throws. */
export async function sendInvites(env: Env, sender: { name: string; email: string }, people: Omit<InviteInfo, 'fromName' | 'fromEmail'>[]): Promise<SendResult> {
  if (!people.length) return { status: 'sent', sent: [], failed: [] };
  if (!invitesOn(env)) return { status: 'not_connected', sent: [], failed: people.map((p) => p.to) };
  const sent: string[] = [];
  const failed: string[] = [];
  let reason: string | undefined;
  await Promise.all(people.map(async (person) => {
    const { subject, text, html } = inviteText({ ...person, fromName: sender.name, fromEmail: sender.email });
    try {
      await controllerFetch(env, '/api/app/mail/send', { fromName: sender.name || person.app || 'Taskivities', to: person.to, subject, text, html, replyTo: sender.email });
      sent.push(person.to);
    } catch (e) {
      reason ??= (e as Error).message;
      failed.push(person.to);
    }
  }));
  return { status: failed.length ? 'failed' : 'sent', sent, failed, reason: failed.length ? `Some invites weren't sent: ${reason}` : undefined };
}
