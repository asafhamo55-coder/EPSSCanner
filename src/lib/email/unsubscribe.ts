// The unsubscribe-link email, sent when someone asks for it on
// /daily/unsubscribe. The digest itself goes out as one Bcc message and so
// cannot carry anyone's personal token; this is how a subscriber gets theirs.

import { escapeHtml, FONT, PALETTE, shell } from './primitives'

export function renderUnsubscribeLink(data: { firstName: string; unsubscribeUrl: string }): {
  subject: string
  html: string
  text: string
} {
  const subject = 'Your TripleQ Daily Maily unsubscribe link'
  const body = `
<tr><td style="padding:0 0 18px 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PALETTE.brandDeep};border-radius:14px;">
    <tr><td style="padding:22px 24px;font:700 19px ${FONT};color:#ffffff;">👋 Leaving the Daily Maily</td></tr>
  </table>
</td></tr>
<tr><td style="padding:0 2px 18px 2px;font:400 14px ${FONT};color:${PALETTE.body};line-height:1.7;">
  Hi ${escapeHtml(data.firstName)}, click below and you will not receive the TripleQ Daily Maily again.<br><br>
  <a href="${escapeHtml(data.unsubscribeUrl)}" style="display:inline-block;background:${PALETTE.brand};color:#ffffff;font:700 14px ${FONT};text-decoration:none;padding:12px 22px;border-radius:10px;">Unsubscribe me</a><br><br>
  <span style="font:400 12px ${FONT};color:${PALETTE.muted};">If you did not ask for this, ignore this email — you stay subscribed.</span>
</td></tr>`
  const text = [
    `Hi ${data.firstName},`,
    ``,
    `Unsubscribe from the TripleQ Daily Maily:`,
    data.unsubscribeUrl,
    ``,
    `If you did not ask for this, ignore this email — you stay subscribed.`,
    ``,
    `TripleQ Group`,
  ].join('\n')
  return {
    subject,
    html: shell({
      title: subject,
      preheader: 'One click to stop receiving the 6 AM digest.',
      bodyHtml: body,
      footerLinksHtml: 'You received this because someone asked for an unsubscribe link for this address.',
    }),
    text,
  }
}
