import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, maskIdentifierLast4 } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { writeAuditLog } from "@/lib/db/audit";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);

    const [user, ownerships, jobs, grants] = await Promise.all([
      db
        .collection<{
          id: string;
          role: string;
          displayName: string;
          preferredLocale: string;
          preferredTimezone: string;
          createdAt: Date;
        }>("users")
        .findOne({ id: actor.id }),
      db
        .collection<{
          deviceId: string;
          acquisitionType: string;
          startedAt: Date;
          endedAt: Date | null;
        }>("device_ownerships")
        .find({ ownerId: actor.id })
        .toArray(),
      db
        .collection<{
          id: string;
          deviceId: string;
          status: string;
          intakeNotes: string;
          createdAt: Date;
          finalizedAt: Date | null;
        }>("repair_jobs")
        .find({ $or: [{ customerId: actor.id }, { technicianId: actor.id }] })
        .limit(200)
        .toArray(),
      db
        .collection<{
          id: string;
          deviceId: string;
          granteeType: string;
          scope: string[];
          expiresAt: Date;
          revokedAt: Date | null;
          createdAt: Date;
        }>("access_grants")
        .find({ grantedBy: actor.id })
        .limit(200)
        .toArray()
    ]);

    if (!user) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Profile unavailable.", 404);
    }

    const devIds = [...new Set(ownerships.map((o) => o.deviceId))];
    const [devices, identifiers] =
      devIds.length > 0
        ? await Promise.all([
            db
              .collection<{
                id: string;
                fixspinId: string;
                category: string;
                brand: string;
                model: string;
                status: string;
              }>("devices")
              .find({ id: { $in: devIds } })
              .toArray(),
            db
              .collection<{ deviceId: string; identifierType: string; last4: string }>(
                "device_identifiers"
              )
              .find({ deviceId: { $in: devIds } })
              .toArray()
          ])
        : [[], []];

    const deviceMap = new Map(devices.map((d) => [d.id, d]));

    const sanitizedDevices = ownerships.map((o) => {
      const dev = deviceMap.get(o.deviceId);
      const idents = identifiers.filter((i) => i.deviceId === o.deviceId);
      return {
        fixspinId: dev?.fixspinId ?? null,
        category: dev?.category ?? null,
        brand: dev?.brand ?? null,
        model: dev?.model ?? null,
        status: dev?.status ?? null,
        acquisitionType: o.acquisitionType,
        startedAt: o.startedAt.toISOString(),
        endedAt: o.endedAt ? o.endedAt.toISOString() : null,
        maskedIdentifiers: idents.map((ident) => ({
          type: ident.identifierType,
          masked: maskIdentifierLast4(ident.last4)
        }))
      };
    });

    await writeAuditLog(db, {
      actorId: actor.id,
      actorRole: actor.role,
      action: "account.data_exported",
      targetType: "profile",
      targetId: actor.id,
      requestId,
      metadata: { device_count: sanitizedDevices.length }
    });

    return NextResponse.json(
      {
        exportedAtUtc: new Date().toISOString(),
        notice:
          "Identifiers are masked for security. Repair records retained for other parties do not include third-party private profile data.",
        profile: {
          id: user.id,
          role: user.role,
          display_name: user.displayName,
          preferred_locale: user.preferredLocale,
          preferred_timezone: user.preferredTimezone,
          created_at: user.createdAt.toISOString()
        },
        devices: sanitizedDevices,
        repairJobs: jobs.map((j) => ({
          id: j.id,
          device_id: j.deviceId,
          status: j.status,
          intake_notes: j.intakeNotes,
          created_at: j.createdAt.toISOString(),
          finalized_at: j.finalizedAt ? j.finalizedAt.toISOString() : null
        })),
        accessGrantsIssued: grants.map((g) => ({
          id: g.id,
          device_id: g.deviceId,
          grantee_type: g.granteeType,
          scope: g.scope,
          expires_at: g.expiresAt.toISOString(),
          revoked_at: g.revokedAt ? g.revokedAt.toISOString() : null,
          created_at: g.createdAt.toISOString()
        }))
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
