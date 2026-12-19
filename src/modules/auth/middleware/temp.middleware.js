import jwt from  "jsonwebtoken"

export const tempAuthMiddleware = (req, res, next) => {
  try {
    const token = req.cookies.token;
    


    if (!token) {
      // Diagnostic metadata only — never log cookie or token values.
      console.warn("[tempAuthMiddleware] Missing temp token cookie", {
        path: req.originalUrl || req.url,
        origin: req.headers.origin || null,
        hasCookieHeader: Boolean(req.headers.cookie),
        cookieNames: Object.keys(req.cookies || {}),
      });
      return res.status(401).json({ msg: "No temp token" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    

    if (!["mfa", "email_otp"].includes(decoded.type)) {
      return res.status(403).json({ msg: "Invalid temp token type" });
    }

    req.user = decoded;

    next();
  } catch(error) {
    
    return res.status(401).json({ msg: "Invalid temp token" });
  }
};