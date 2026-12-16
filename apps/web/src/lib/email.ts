import nodemailer from "nodemailer";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getServerSecrets } from "@/lib/env";

export async function sendBackupEmailVerification(to: string, verificationUrl: string) {
  const { smtpHost, smtpPort, smtpUser, smtpPass, emailFrom } = getServerSecrets();
  const isProduction = process.env.NODE_ENV === "production";
  if (!smtpHost || !smtpPort || (isProduction && (!smtpUser || !smtpPass))) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "Email delivery is not configured for backup email verification.",
      503
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    ...(smtpUser && smtpPass ? { auth: { user: smtpUser, pass: smtpPass } } : {})
  });
  await transporter.sendMail({
    from: emailFrom,
    to,
    subject: "Verify your FixSpin backup contact email",
    text: `Verify this backup contact email within 15 minutes: ${verificationUrl}`,
    html: `<p>Verify this backup contact email within 15 minutes.</p><p><a href="${verificationUrl}">Verify email</a></p>`
  });
}
