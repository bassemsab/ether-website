import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  getRunnerProfiles,
  verifyRunnerProfiles,
  deleteRunnerProfile,
  startProfileAuth,
  finishProfileAuth,
  createRunnerProfile,
} from "$lib/server/agent-bridge";

export const GET: RequestHandler = async ({ cookies, locals, url }) => {
  const isAuth = cookies.get("ether_admin_auth") === "true" || !!locals.user;
  if (!isAuth) {
    return json({ success: false, error: "Non autorisé" }, { status: 401 });
  }

  try {
    const verify = url.searchParams.get("verify") === "1";
    const profiles = verify
      ? await verifyRunnerProfiles(
          url.searchParams.get("profile") || undefined,
        )
      : await getRunnerProfiles(false);
    return json({ success: true, profiles, verified: verify });
  } catch (err: any) {
    return json({ success: false, error: err.message }, { status: 500 });
  }
};

export const POST: RequestHandler = async ({ request, cookies, locals }) => {
  const isAuth = cookies.get("ether_admin_auth") === "true" || !!locals.user;
  if (!isAuth) {
    return json({ success: false, error: "Non autorisé" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const action = body.action;
    const profile = (body.profile || "").trim();

    if (action === "verify_profiles") {
      const profiles = await verifyRunnerProfiles(profile || undefined);
      return json({ success: true, profiles, verified: true });
    }

    if (action === "delete_profile") {
      if (!profile) {
        return json(
          { success: false, error: "Nom de profil requis" },
          { status: 400 },
        );
      }
      const result = await deleteRunnerProfile(profile);
      return json({
        success: true,
        deleted: result.deleted,
        profiles: result.profiles,
      });
    }

    if (action === "create_profile") {
      const result = await createRunnerProfile(profile || "primary");
      return json({
        success: true,
        profile: result.profile,
        authUrl: result.authUrl,
      });
    }

    if (action === "start_auth") {
      const target = profile || "primary";
      const { authUrl } = await startProfileAuth(target);
      return json({ success: true, profile: target, authUrl });
    }

    if (action === "finish_auth") {
      const target = profile || "primary";
      const code = (body.code || "").trim();
      if (!code) {
        return json(
          { success: false, error: "Code d'autorisation requis" },
          { status: 400 },
        );
      }
      const result = await finishProfileAuth(target, code);
      return json({ success: true, profile: target, email: result.email });
    }

    return json({ success: false, error: "Action inconnue" }, { status: 400 });
  } catch (err: any) {
    return json({ success: false, error: err.message }, { status: 500 });
  }
};
