const isProduction = () =>
  process.env.NODE_ENV === "production" || process.env.VERCEL === "1";

export const getCookieOptions = (maxAge) => {
  const isProd = isProduction();
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "none" : "lax",
    path: "/",
    // CHIPS (Partitioned) allows cookies to work in browsers that restrict
    // unpartitioned third-party cookies across *.vercel.app sites.
    ...(isProd ? { partitioned: true } : {}),
    ...(maxAge !== undefined ? { maxAge } : {}),
  };
};

export const setAuthCookie = (res, accessToken, refreshToken) => {
  res.cookie("accessToken", accessToken, getCookieOptions(1000 * 60 * 15)); // 15 min
  res.cookie("refreshToken", refreshToken, getCookieOptions(1000 * 60 * 60 * 24 * 7)); // 7 days
};

export const clearTempAuthCookies = (res) => {
  const opts = getCookieOptions();
  res.clearCookie("token", opts);
  res.clearCookie("mfaSetupToken", opts);
};

export const clearAuthCookie = (res) => {
  const opts = getCookieOptions();
  res.clearCookie("token", opts);
  res.clearCookie("mfaSetupToken", opts);
  res.clearCookie("accessToken", opts);
  res.clearCookie("refreshToken", opts);
};

export const setTempAuthCookie = (res, token) => {
  res.cookie("token", token, getCookieOptions(1000 * 60 * 5)); // 5 min
};

export const setMfaSetupCookie = (res, token) => {
  res.cookie("mfaSetupToken", token, getCookieOptions(5 * 60 * 1000)); // 5 min
};