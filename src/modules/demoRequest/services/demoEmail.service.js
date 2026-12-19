import { sendEmail } from "../../../shared/services/email/email.service.js"

const generateRequesterHtml = (fullName) => `
  <h3>Hello ${fullName},</h3>
  <p>We have successfully received your demo request! Our team will review it and provision your 14-day trial access shortly.</p>
  <p>Thank you,<br/>MSaaS Team</p>
`;

const generateSuperAdminHtml = ({ fullName, companyName, workEmail, phoneNumber, useCase }) => `
  <h3>New Demo Request Alert</h3>
  <p><strong>Name:</strong> ${fullName}</p>
  <p><strong>Company:</strong> ${companyName}</p>
  <p><strong>Email:</strong> ${workEmail}</p>
  <p><strong>Phone:</strong> ${phoneNumber || "N/A"}</p>
  <p><strong>Use Case:</strong> ${useCase || "N/A"}</p>
`;

export const sendDemoRequestNotifications = async (demoData) => {
  const { fullName, workEmail } = demoData;
  const superAdminEmail =
    process.env.SUPERADMIN_EMAIL || "manojacccenture@gmail.com";

  const notifications = [
    {
      target: "requester",
      payload: {
        to: workEmail,
        subject: "Request Received - MSaaS Demo",
        html: generateRequesterHtml(fullName),
        operation: "demo_request_requester",
      },
    },
    {
      target: "SuperAdmin",
      payload: {
        to: superAdminEmail,
        subject: "New Lead - MSaaS Demo Request",
        html: generateSuperAdminHtml(demoData),
        operation: "demo_request_superadmin",
      },
    },
  ];

  // Run both notifications independently so one failure never blocks the other.
  const results = await Promise.allSettled(
    notifications.map(({ payload }) => sendEmail(payload))
  );

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      const target = notifications[index].target;
      const err = result.reason;
      console.error(
        `Email dispatch failed for ${target}:`,
        {
          operation: notifications[index].payload.operation,
          code: err?.code || null,
          command: err?.command || null,
          responseCode: err?.responseCode || null,
          message: err?.message || String(err),
        }
      );
    }
  });

  return results;
};



const generateTrialActivationHtml = ({
  companyName,
  email,
  password,
}) => `
  <div style="font-family: Arial; padding: 20px;">

    <h2>Welcome to MSaaS 🚀</h2>

    <p>Your trial account has been activated successfully.</p>

    <p>
      <strong>Company:</strong> ${companyName}
    </p>

    <p>
      <strong>Email:</strong> ${email}
    </p>

    <p>
      <strong>Temporary Password:</strong> ${password}
    </p>

    <p>
      Login Here:
    </p>

    <a href="${process.env.FRONTEND_URL}">
      ${process.env.FRONTEND_URL}
    </a>

    <br /><br />

    <p>
      Please change your password after first login.
    </p>

    <p>
      Thank you,<br/>
      MSaaS Team
    </p>

  </div>
`;

export const sendTrialActivation = async ({
  companyName,
  email,
  password,
}) => {

  return sendEmail({
    to: email,

    subject: "Your MSaaS Trial Account is Ready",

    html: generateTrialActivationHtml({
      companyName,
      email,
      password,
    }),

    operation: "trial_activation",
  });
};