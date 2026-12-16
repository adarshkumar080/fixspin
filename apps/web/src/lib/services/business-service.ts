import {
  AppError,
  CreateBusinessInputSchema,
  ERROR_CODES,
  InviteBusinessMemberSchema,
  UpdateBusinessMemberStatusSchema,
  type UserRole
} from "@fixspin/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function createBusiness(args: {
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ businessId: string }> {
  if (args.actorRole !== "shop_admin" && args.actorRole !== "platform_admin") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only shop_admin or platform_admin accounts may create repair shops.",
      403
    );
  }
  const parsed = CreateBusinessInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid business details.",
      400
    );
  }
  const input = parsed.data;
  const { data, error } = await args.admin.rpc("create_business_tx", {
    p_actor_id: args.actorId,
    p_name: input.name,
    p_city: input.city ?? null,
    p_region_code: input.regionCode,
    p_request_id: args.requestId
  });

  if (error || !data) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to create business.", 500);
  }

  return { businessId: String(data) };
}

export async function inviteBusinessMember(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ memberId: string }> {
  const parsed = InviteBusinessMemberSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid member invitation.",
      400
    );
  }
  const input = parsed.data;

  // Verify actor is active shop_admin of businessId (or platform_admin)
  if (args.actorRole !== "platform_admin") {
    const { data: adminMember } = await args.supabase
      .from("business_members")
      .select("id")
      .eq("business_id", input.businessId)
      .eq("user_id", args.actorId)
      .eq("member_role", "shop_admin")
      .eq("status", "active")
      .maybeSingle();

    if (!adminMember) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Only active shop admins can invite members.", 403);
    }
  }

  // Look up invited user by email via admin auth API (never expose user enumeration cleanly)
  const { data: usersList, error: listErr } = await args.admin.auth.admin.listUsers({
    page: 1,
    perPage: 100
  });
  if (listErr) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to process invitation.", 500);
  }
  const targetUser = usersList.users.find(
    (u) => u.email?.toLowerCase() === input.userEmail.toLowerCase()
  );
  if (!targetUser) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND_OR_DENIED,
      "No eligible FixSpin account matched that email address.",
      404
    );
  }

  const { data: member, error: insertErr } = await args.supabase
    .from("business_members")
    .insert({
      business_id: input.businessId,
      user_id: targetUser.id,
      member_role: input.memberRole,
      status: "invited",
      invited_by: args.actorId
    })
    .select("id")
    .single();

  if (insertErr || !member) {
    throw new AppError(ERROR_CODES.CONFLICT, "User is already associated with this shop.", 409);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: "business_member.invited",
    p_target_type: "business_member",
    p_target_id: member.id as string,
    p_request_id: args.requestId,
    p_metadata: { business_id: input.businessId, member_role: input.memberRole }
  });

  return { memberId: member.id as string };
}

export async function updateBusinessMemberStatus(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ memberId: string; status: string }> {
  const parsed = UpdateBusinessMemberStatusSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid member status update.",
      400
    );
  }
  const input = parsed.data;

  const { data: updated, error } = await args.supabase
    .from("business_members")
    .update({
      status: input.status,
      ...(input.status === "active" ? { approved_by: args.actorId } : {})
    })
    .eq("id", input.memberId)
    .select("id, business_id, user_id, member_role, status")
    .maybeSingle();

  if (error || !updated) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  // When approving a technician/shop_admin member, synchronize server-side profile role if currently customer
  if (input.status === "active") {
    const { data: targetProfile } = await args.admin
      .from("profiles")
      .select("role")
      .eq("id", updated.user_id)
      .maybeSingle();

    if (targetProfile?.role === "customer") {
      await args.admin
        .from("profiles")
        .update({ role: updated.member_role as string })
        .eq("id", updated.user_id);
    }
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: `business_member.${input.status}`,
    p_target_type: "business_member",
    p_target_id: updated.id as string,
    p_request_id: args.requestId,
    p_metadata: { business_id: updated.business_id, status: input.status }
  });

  return {
    memberId: updated.id as string,
    status: updated.status as string
  };
}
