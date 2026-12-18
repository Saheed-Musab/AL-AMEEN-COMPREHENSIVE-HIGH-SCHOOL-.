export interface EnquiryEmailInput {
  id: string;
  parent_name: string;
  phone: string;
  class_of_interest: string;
  message: string;
  channel: string;
}

export interface EnquiryEmailPayload {
  to: string[];
  subject: string;
  text: string;
}

export interface EnquiryEmailDispatchResult {
  dispatched: boolean;
  reason?: string;
}

export function getPrivateEnquiryRecipient(): string {
  return (process.env.SCHOOL_ENQUIRY_EMAIL || '').trim();
}

export function buildEnquiryEmailPayload(enquiry: EnquiryEmailInput): EnquiryEmailPayload {
  const recipient = getPrivateEnquiryRecipient();
  const submittedAt = new Date().toISOString();
  return {
    to: recipient ? [recipient] : [],
    subject: `Al-Ameen School Enquiry (${enquiry.class_of_interest}) — ${enquiry.parent_name}`,
    text: [
      'New Website Enquiry — Al-Ameen Comprehensive High School',
      '--------------------------------------------------------',
      `Enquiry ID: ${enquiry.id}`,
      `Submitted At: ${submittedAt}`,
      `Visitor / Parent Name: ${enquiry.parent_name}`,
      `Phone Number: ${enquiry.phone}`,
      `Subject / Class of Interest: ${enquiry.class_of_interest}`,
      `Channel: ${enquiry.channel}`,
      '',
      'Message:',
      enquiry.message,
    ].join('\n'),
  };
}

export async function dispatchEnquiryEmail(
  enquiry: EnquiryEmailInput
): Promise<EnquiryEmailDispatchResult> {
  const recipient = getPrivateEnquiryRecipient();
  if (!recipient) {
    return { dispatched: false, reason: 'email_recipient_not_configured' };
  }

  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    return { dispatched: false, reason: 'email_provider_not_configured' };
  }

  const fromAddress =
    (process.env.SCHOOL_ENQUIRY_FROM_EMAIL || '').trim() ||
    'Al-Ameen School Enquiries <onboarding@resend.dev>';
  const payload = buildEnquiryEmailPayload(enquiry);

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddress,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
      }),
    });
    if (!res.ok) {
      return { dispatched: false, reason: `provider_http_${res.status}` };
    }
    return { dispatched: true };
  } catch {
    return { dispatched: false, reason: 'provider_network_error' };
  }
}
