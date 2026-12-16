import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, maskIdentifierLast4 } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const admin = getSupabaseAdminClient();

    const [{ data: profile }, { data: ownerships }, { data: jobs }, { data: grants }] =
      await Promise.all([
        supabase
          .from("profiles")
          .select("id, role, display_name, preferred_locale, preferred_timezone, created_at")
          .eq("id", actor.id)
          .single(),
        supabase
          .from("device_ownerships")
          .select(
            "device_id, acquisition_type, started_at, ended_at, devices(fixspin_id, category, brand, model, status, device_identifiers(identifier_type, last4))"
          )
          .eq("owner_id", actor.id),
        supabase
          .from("repair_jobs")
          .select("id, device_id, status, intake_notes, created_at, finalized_at")
          .or(`customer_id.eq.${actor.id},technician_id.eq.${actor.id}`)
          .limit(200),
        supabase
          .from("access_grants")
          .select("id, device_id, grantee_type, scope, expires_at, revoked_at, created_at")
          .eq("granted_by", actor.id)
          .limit(200)
      ]);

    if (!profile) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Profile unavailable.", 404);
    }

    const sanitizedDevices = (ownerships ?? []).map((o) => {
      const dev = o.devices as unknown as {
        fixspin_id: string;
        category: string;
        brand: string;
        model: string;
        status: string;
        device_identifiers?: Array<{ identifier_type: string; last4: string }>;
      } | null;
      return {
        fixspinId: dev?.fixspin_id ?? null,
        category: dev?.category ?? null,
        brand: dev?.brand ?? null,
        model: dev?.model ?? null,
        status: dev?.status ?? null,
        acquisitionType: o.acquisition_type,
        startedAt: o.started_at,
        endedAt: o.ended_at,
        maskedIdentifiers: (dev?.device_identifiers ?? []).map((ident) => ({
          type: ident.identifier_type,
          masked: maskIdentifierLast4(ident.last4)
        }))
      };
    });

    await admin.rpc("write_audit_log", {
      p_actor_id: actor.id,
      p_actor_role: actor.role,
      p_action: "account.data_exported",
      p_target_type: "profile",
      p_target_id: actor.id,
      p_request_id: requestId,
      p_metadata: { device_count: sanitizedDevices.length }
    });

    return NextResponse.json(
      {
        exportedAtUtc: new Date().toISOString(),
        notice:
          "Identifiers are masked for security. Repair records retained for other parties do not include third-party private profile data.",
        profile,
        devices: sanitizedDevices,
        repairJobs: jobs ?? [],
        accessGrantsIssued: grants ?? []
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
