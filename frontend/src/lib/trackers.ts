/**
 * Spotting tracking pixels: images that only exist to tell the sender you
 * opened their email. Known email-tracking hosts are named after the service;
 * any other remote image of 1 or 2 pixels counts too.
 */

const KNOWN: [suffix: string, name: string][] = [
  ["list-manage.com", "Mailchimp"],
  ["mailchimp.com", "Mailchimp"],
  ["hubspotemail.net", "HubSpot"],
  ["hubspotlinks.com", "HubSpot"],
  ["hubspotstarter.net", "HubSpot"],
  ["track.hubspot.com", "HubSpot"],
  ["hs-analytics.net", "HubSpot"],
  ["sendgrid.net", "SendGrid"],
  ["sendgrid.com", "SendGrid"],
  ["mandrillapp.com", "Mailchimp Transactional"],
  ["mailgun.org", "Mailgun"],
  ["mailgun.net", "Mailgun"],
  ["sparkpostmail.com", "SparkPost"],
  ["exct.net", "Salesforce Marketing Cloud"],
  ["exacttarget.com", "Salesforce Marketing Cloud"],
  ["pardot.com", "Salesforce Pardot"],
  ["mktoresp.com", "Marketo"],
  ["mktdns.com", "Marketo"],
  ["klaviyomail.com", "Klaviyo"],
  ["klaviyo.com", "Klaviyo"],
  ["rs6.net", "Constant Contact"],
  ["createsend.com", "Campaign Monitor"],
  ["createsend1.com", "Campaign Monitor"],
  ["mjt.lu", "Mailjet"],
  ["convertkit-mail.com", "ConvertKit"],
  ["convertkit-mail2.com", "ConvertKit"],
  ["intercom-mail.com", "Intercom"],
  ["customeriomail.com", "Customer.io"],
  ["pstmrk.it", "Postmark"],
  ["awstrack.me", "Amazon SES"],
  ["iterable.com", "Iterable"],
  ["braze.com", "Braze"],
  ["mailtrack.io", "Mailtrack"],
  ["yesware.com", "Yesware"],
  ["mixmax.com", "Mixmax"],
  ["superhuman.com", "Superhuman"],
  ["mailfoogae.appspot.com", "Streak"],
  ["bananatag.com", "Bananatag"],
  ["getnotify.com", "Notify"],
  ["sidekickopen01.com", "HubSpot Sales"],
  ["emltrk.com", "Litmus"],
  ["litmus.com", "Litmus"],
  ["substackcdn.com", "Substack"],
  ["mailerlite.com", "MailerLite"],
  ["mlsend.com", "MailerLite"],
  ["activehosted.com", "ActiveCampaign"],
  ["acemlna.com", "ActiveCampaign"],
  ["sendinblue.com", "Brevo"],
  ["brevo.com", "Brevo"],
  ["sibautomation.com", "Brevo"],
  ["omnisend.com", "Omnisend"],
  ["drip.com", "Drip"],
  ["getdrip.com", "Drip"],
  ["aweber.com", "AWeber"],
  ["e2ma.net", "Emma"],
  ["mcsv.net", "Mailchimp"],
];

// Campaign Monitor sends from cmail1.com, cmail2.com, …
const NUMBERED: [RegExp, string][] = [[/(^|\.)cmail\d+\.com$/, "Campaign Monitor"]];

// Paths that give a tracker away whatever the host.
const PATHS = /\/(wf\/open|track\/open|e\/o\/|open\.php|o\.gif|pixel\.gif|trk\/|tracking\/open)/i;

/** The tracking service an image comes from, or null if it doesn't look like one. */
export function trackerOf(src: string, width?: string | null, height?: string | null, style?: string | null): string | null {
  let url: URL;
  try {
    url = new URL(src.trim(), "https://x.invalid");
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  for (const [suffix, name] of KNOWN) {
    if (host === suffix || host.endsWith("." + suffix)) return name;
  }
  for (const [re, name] of NUMBERED) if (re.test(host)) return name;
  if (tiny(width, height, style) || PATHS.test(url.pathname)) return siteOf(host);
  return null;
}

/** 1 or 2 pixels, or hidden. */
function tiny(width?: string | null, height?: string | null, style?: string | null) {
  const px = (v?: string | null) => (v ? parseFloat(v) : NaN);
  const s = (style ?? "").toLowerCase().replace(/\s+/g, "");
  const sw = /(?:^|;)width:(\d+(?:\.\d+)?)px/.exec(s)?.[1];
  const sh = /(?:^|;)height:(\d+(?:\.\d+)?)px/.exec(s)?.[1];
  const first = (a: number, b: number) => (Number.isFinite(a) ? a : b);
  const w = first(px(width), px(sw));
  const h = first(px(height), px(sh));
  if (w <= 2 && h <= 2) return true;
  return /display:none|visibility:hidden/.test(s) && !(w > 2 && h > 2);
}

/** "news.example.co.uk" → "example.co.uk" (roughly: two labels, three for short country domains). */
function siteOf(host: string) {
  const parts = host.split(".");
  const n = parts.length >= 3 && parts[parts.length - 2].length <= 3 && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-n).join(".");
}
