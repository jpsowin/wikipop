// Sends the daily email through Amazon SES. Recipients and unsubscribe handling
// come from the SES contact list "wikipop" (topic "daily"): SES adds the
// unsubscribe link and one-click header, and skips anyone who opted out.
//
// Needs the AWS SDK at run time (the workflow does `npm install --no-save
// @aws-sdk/client-sesv2`) and AWS credentials from the environment.

const REGION = process.env.AWS_REGION || "us-east-1";
const LIST_NAME = "wikipop";
const TOPIC = "daily";
const FROM = process.env.FROM_ADDRESS || "WikiPop <hello@wikipop.sowin.io>";
// Optional: where replies go (a real mailbox). Kept out of the repo, set as a secret.
const REPLY_TO = process.env.REPLY_TO || "";
const CONCURRENCY = 8; // SES allows 14 sends a second on this account

function client() {
  const { SESv2Client } = require("@aws-sdk/client-sesv2");
  return new SESv2Client({ region: REGION });
}

// Everyone subscribed to the daily topic (SES hides opted-out contacts).
async function listRecipients() {
  const { ListContactsCommand } = require("@aws-sdk/client-sesv2");
  const ses = client();
  const emails = [];
  let token;
  do {
    const res = await ses.send(new ListContactsCommand({
      ContactListName: LIST_NAME,
      Filter: { FilteredStatus: "OPT_IN", TopicFilter: { TopicName: TOPIC } },
      PageSize: 1000,
      NextToken: token,
    }));
    for (const c of res.Contacts || []) emails.push(c.EmailAddress);
    token = res.NextToken;
  } while (token);
  return emails;
}

async function sendOne(ses, { subject, html, text }, to) {
  const { SendEmailCommand } = require("@aws-sdk/client-sesv2");
  const command = new SendEmailCommand({
    FromEmailAddress: FROM,
    Destination: { ToAddresses: [to] },
    ...(REPLY_TO ? { ReplyToAddresses: [REPLY_TO] } : {}),
    ListManagementOptions: { ContactListName: LIST_NAME, TopicName: TOPIC },
    Content: {
      Simple: {
        Subject: { Data: subject, Charset: "UTF-8" },
        Body: {
          Html: { Data: html, Charset: "UTF-8" },
          Text: { Data: text, Charset: "UTF-8" },
        },
      },
    },
  });
  for (let attempt = 1; ; attempt++) {
    try {
      await ses.send(command);
      return true;
    } catch (err) {
      const retry = ["ThrottlingException", "TooManyRequestsException"].includes(err.name) && attempt < 5;
      if (!retry) {
        console.error(`Failed for one recipient: ${err.name}`);
        return false;
      }
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

// Sends to the given addresses a few at a time. Returns { sent, failed }.
async function sendTo(message, recipients) {
  const ses = client();
  let sent = 0;
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < recipients.length) {
      const to = recipients[next++];
      (await sendOne(ses, message, to)) ? sent++ : failed++;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { sent, failed };
}

module.exports = { listRecipients, sendTo };
