import { getRedis } from "../../../config/redis/redis.js";
import { sendEmail } from "../../../shared/services/email/email.service.js";
import crypto from "crypto";

export const generateEmailOtp = async (user) => {
  const redis = getRedis();

const otpKey = `auth:otp:${user.email}:${user._id}`;
const cooldownKey = `auth:otp:cooldown:${user.email}:${user._id}`;

  // 🔒 cooldown check (30 sec)
  const cooldown = await redis.get(cooldownKey);
  if (cooldown) {
    throw new Error("Please wait before requesting another OTP");
  }

  // 🔐 secure OTP
  const otp = crypto.randomInt(100000, 1000000).toString();

  const hashedOtp = crypto
    .createHash("sha256")
    .update(otp)
    .digest("hex");

  // ✅ store OTP (5 min)
  await redis.set(otpKey, hashedOtp, { EX: 300 });

  // ✅ set cooldown (30 sec)
  await redis.set(cooldownKey, "1", { EX: 30 });

  // 🔑 DEV / LOCAL LOGGING: Print OTP to backend console for easy developer testing
  if (process.env.NODE_ENV !== "production") {
    console.log(`\n🔑 [DEV AUTH OTP] ${user.email} -> OTP: ${otp}\n`);
  }

  // Await email send before returning so Vercel serverless does not freeze the
  // container mid-SMTP handshake. Errors are logged without failing login.
  try {
    await sendEmail({
      to: user.email,
      subject: "Your OTP",
      html: `<b>${otp}</b>`,
      operation: "auth_email_otp",
    });
  } catch (error) {
    console.error(`[Email Failed] Failed to send OTP to ${user.email}:`, {
      operation: "auth_email_otp",
      code: error?.code || null,
      command: error?.command || null,
      responseCode: error?.responseCode || null,
      message: error?.message || String(error),
    });
  }

  return otp;
};