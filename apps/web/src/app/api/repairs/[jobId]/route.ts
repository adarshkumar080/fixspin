import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";

export async function GET(
  req: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { jobId } = await context.params;
    const { supabase } = await requireAuthenticatedActor();

    const { data: job, error } = await supabase
      .from("repair_jobs")
      .select("*, devices(fixspin_id, brand, model, category)")
      .eq("id", jobId)
      .maybeSingle();

    if (error || !job) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const [{ data: estimates }, { data: approvals }, { data: record }, { data: parts }, { data: amendments }, { data: disputes }] =
      await Promise.all([
        supabase
          .from("repair_estimates")
          .select("*")
          .eq("repair_job_id", jobId)
          .order("version", { ascending: false }),
        supabase
          .from("repair_approvals")
          .select("*")
          .eq("repair_job_id", jobId)
          .order("decided_at", { ascending: false }),
        supabase
          .from("repair_records")
          .select("*")
          .eq("repair_job_id", jobId)
          .maybeSingle(),
        supabase
          .from("repair_parts")
          .select("*")
          .eq("repair_job_id", jobId)
          .order("created_at", { ascending: true }),
        supabase
          .from("repair_amendments")
          .select("*")
          .eq("repair_job_id", jobId)
          .order("created_at", { ascending: true }),
        supabase
          .from("disputes")
          .select("*")
          .eq("repair_job_id", jobId)
          .order("created_at", { ascending: false })
      ]);

    return NextResponse.json(
      {
        job,
        estimates: estimates ?? [],
        approvals: approvals ?? [],
        record: record ?? null,
        parts: parts ?? [],
        amendments: amendments ?? [],
        disputes: disputes ?? []
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
