import { getUserModel } from "../../global/users/models/user.model.js";
import { verifyPassword } from "../../../shared/services/hashPassword/hash.service.js";
import { generateEmailOtp } from "./otp.service.js";
import { generateTempToken } from "../authUtils/token.utils.js";
import { requireRedis } from "../../../config/redis/redis.js";

const createHttpError = (message, statusCode) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

export const loginService = async (email, password) => {
  if (!email || !password) {
    throw createHttpError("Email and password are required", 400);
  }

  const User = getUserModel();

  const redis = requireRedis();


  //  check if session already exists
  const existingSessionKey = `auth:email:${email}`;
  const existingSession = await redis.get(existingSessionKey);
  





  if (existingSession) {
    const session = JSON.parse(existingSession);

    return {
      emailOtpRequired: !session.mfaEnabled,
      mfaRequired: session.mfaEnabled,
      token: generateTempToken(session.userId, session.mfaEnabled ? "mfa" : "email_otp",email),
    };
  }


  //  only hit DB if no session
  const user = await User.findOne({ email }).select("_id password email mfaEnabled mfaSecret isFirstTimeLogin")


  if (!user) throw createHttpError("Invalid email or password", 401);

  const isMatch = await verifyPassword(user.password, password);
  if (!isMatch) throw createHttpError("Invalid email or password", 401);

  // =========================
  // MFA FLOW
  // =========================

  if (user.mfaEnabled) {
    const token = generateTempToken(user._id, "mfa",user.email);

    await redis.setEx(
      `auth:session:${user._id}`,
      300,
      JSON.stringify({
        userId: user._id,
        email: user.email,
        mfaSecret: user.mfaSecret,
        isFirstTimeLogin: user.isFirstTimeLogin,
        type: user.mfaEnabled ? "mfa" : "email_otp" // 🔥 ADD THIS
      })
    );

    

    await redis.setEx(
      `auth:email:${user.email}`,
      300,
      JSON.stringify({
        userId: user._id,
        mfaEnabled: user.mfaEnabled,
      })
    );

    return {
      mfaRequired: true,
      token,
    };
  }

  else {

    // =========================
    // EMAIL OTP FLOW
    // =========================
    const otp = await generateEmailOtp(user);


    await redis.setEx(
      `auth:session:${user._id}`,
      300,
      JSON.stringify({
        userId: user._id,
        email: user.email,
        isFirstTimeLogin: user.isFirstTimeLogin,
        type: user.mfaEnabled ? "mfa" : "email_otp" // 🔥 ADD THIS
      })
    );

    const token = generateTempToken(user._id, "email_otp",user.email);

    return {
      emailOtpRequired: true,
      token,
    };
  }
};