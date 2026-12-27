<script lang="ts">
  import BrandMark from "$lib/components/brand-mark.svelte";
  import type { PageData } from "./$types";

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  let profiles = $state(data.profiles || []);
  let activeAuthProfile = $state<string | null>(null);
  let authUrl = $state<string | null>(null);
  let authCode = $state("");
  let loading = $state(false);
  let verifying = $state(false);
  let verifyingProfile = $state<string | null>(null);
  let confirmDeleteProfile = $state<string | null>(null);
  let deletingProfile = $state<string | null>(null);
  let error = $state<string | null>(null);
  let successMsg = $state<string | null>(null);
  let newProfileName = $state("");
  let showAddModal = $state(false);

  const displayProfileNames = $derived(profiles.map((p: any) => p.name));

  async function handleRefresh(verifyLive: boolean = true, targetProfile?: string) {
    error = null;
    if (verifyLive) {
      verifying = true;
      verifyingProfile = targetProfile || null;
    } else {
      loading = true;
    }
    try {
      const res = verifyLive
        ? await fetch("/api/admin/profiles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "verify_profiles",
              ...(targetProfile ? { profile: targetProfile } : {}),
            }),
          })
        : await fetch("/api/admin/profiles");
      const resData = await res.json();
      if (resData.success) {
        profiles = resData.profiles;
        if (verifyLive) {
          successMsg = targetProfile
            ? `Vérification terminée pour le profil [${targetProfile}].`
            : `Vérification en direct terminée (${resData.profiles.length} profil${resData.profiles.length > 1 ? "s" : ""}).`;
        }
      } else {
        error = resData.error || "Impossible d'actualiser les profils.";
      }
    } catch (err: any) {
      error = err?.message || "Erreur réseau lors de la vérification.";
    } finally {
      loading = false;
      verifying = false;
      verifyingProfile = null;
    }
  }

  async function handleDeleteProfile(profileName: string) {
    deletingProfile = profileName;
    error = null;
    successMsg = null;

    try {
      const res = await fetch("/api/admin/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_profile",
          profile: profileName,
        }),
      });
      const resData = await res.json();
      if (resData.success) {
        profiles = resData.profiles;
        confirmDeleteProfile = null;
        if (activeAuthProfile === profileName) {
          activeAuthProfile = null;
          authUrl = null;
          authCode = "";
        }
        successMsg = `Profil [${profileName}] supprimé définitivement.`;
      } else {
        error = resData.error || "Impossible de supprimer le profil.";
      }
    } catch (err: any) {
      error = err?.message || "Erreur lors de la suppression.";
    } finally {
      deletingProfile = null;
    }
  }

  function formatCheckedAt(iso?: string | null): string {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  async function handleCreateProfile() {
    const name = (newProfileName || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    if (!name) return;
    loading = true;
    error = null;

    try {
      const res = await fetch("/api/admin/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_profile", profile: name }),
      });
      const resData = await res.json();
      if (resData.success) {
        successMsg = `Profil [${name}] créé avec succès !`;
        showAddModal = false;
        newProfileName = "";
        activeAuthProfile = name;
        authUrl = resData.authUrl;
        await handleRefresh(false);
      } else {
        error = resData.error || "Impossible de créer le profil.";
      }
    } catch (err: any) {
      error = err.message;
    } finally {
      loading = false;
    }
  }

  async function handleStartAuth(profileName: string) {
    activeAuthProfile = profileName;
    authUrl = null;
    authCode = "";
    error = null;
    successMsg = null;
    loading = true;

    try {
      const res = await fetch("/api/admin/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_auth", profile: profileName }),
      });
      const resData = await res.json();
      if (resData.success) {
        authUrl = resData.authUrl;
      } else {
        error = resData.error || "Impossible de générer le lien de connexion.";
      }
    } catch (err: any) {
      error = err.message;
    } finally {
      loading = false;
    }
  }

  async function handleFinishAuth() {
    if (!authCode.trim() || !activeAuthProfile) return;
    loading = true;
    error = null;

    try {
      const res = await fetch("/api/admin/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "finish_auth",
          profile: activeAuthProfile,
          code: authCode.trim(),
        }),
      });
      const resData = await res.json();
      if (resData.success) {
        successMsg = `Profil [${activeAuthProfile}] connecté avec succès (${resData.email}) !`;
        const verifiedName = activeAuthProfile;
        activeAuthProfile = null;
        authUrl = null;
        authCode = "";
        await handleRefresh(true, verifiedName);
      } else {
        error = resData.error || "Code d'autorisation invalide.";
      }
    } catch (err: any) {
      error = err.message;
    } finally {
      loading = false;
    }
  }
</script>

<svelte:head>
  <title>Gestion des Profils Google IA · Ether Admin</title>
</svelte:head>

<div class="min-h-screen bg-background text-foreground font-neue grain-overlay flex flex-col">
  <!-- Top Navigation Header -->
  <header class="h-16 border-b border-black/10 bg-surface/80 backdrop-blur px-6 flex items-center justify-between">
    <div class="flex items-center gap-3">
      <a href="/admin" class="hover:opacity-80 transition-opacity">
        <BrandMark class="h-8 w-8" />
      </a>
      <span class="text-black/20">/</span>
      <span class="font-display font-medium text-sm">Profils Google & Runner IA</span>
    </div>

    <div class="flex items-center gap-3 text-xs font-mono">
      <a
        href="/admin"
        class="px-3 py-1.5 rounded-full border border-black/10 bg-surface hover:bg-surface/80 text-muted-foreground hover:text-foreground transition-all"
      >
        Console SQL
      </a>
      <a
        href="/studio"
        class="px-3.5 py-1.5 rounded-full bg-brand text-white font-medium shadow-retro-sm hover:bg-brand/90 transition-all"
      >
        Ouvrir Studio ↗
      </a>
    </div>
  </header>

  <!-- Main Content -->
  <main class="flex-1 max-w-5xl w-full mx-auto p-6 md:p-10 space-y-8">
    <!-- Intro Header -->
    <div class="space-y-2">
      <h1 class="font-display text-3xl font-normal tracking-tight text-foreground">
        Profils Google & Sessions Multi-Tenants
      </h1>
      <p class="text-sm text-muted-foreground leading-relaxed max-w-2xl">
        Gérez les comptes Google connectés sur le runner Kubernetes. Chaque projet bénéficie d'un bac à sable isolé
        sur le volume persistant (<code class="font-mono text-xs bg-black/5 px-1 py-0.5 rounded">/data/tenants/&lt;slug&gt;</code>)
        sans risque de collision d'historique.
      </p>
    </div>

    {#if successMsg}
      <div class="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 text-xs font-mono flex items-center justify-between">
        <span>✓ {successMsg}</span>
        <button onclick={() => (successMsg = null)} class="hover:opacity-70">✕</button>
      </div>
    {/if}

    {#if error}
      <div class="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-800 text-xs font-mono flex items-center justify-between">
        <span>⚠️ {error}</span>
        <button onclick={() => (error = null)} class="hover:opacity-70">✕</button>
      </div>
    {/if}

    <!-- Action Toolbar -->
    <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-2xl bg-surface/60 border border-black/10">
      <div class="space-y-0.5">
        <div class="text-xs font-mono font-semibold text-foreground flex items-center gap-2">
          <span class="w-2 h-2 rounded-full bg-brand"></span>
          <span>Pool Multi-Comptes Google ({displayProfileNames.length} profils configurés)</span>
        </div>
        <p class="text-[11px] text-muted-foreground font-mono">
          Basculement transparent activé : en cas de quota 429 atteint, le runner bascule automatiquement sur le compte suivant.
        </p>
      </div>

      <div class="flex items-center gap-2 w-full sm:w-auto justify-end">
        <button
          onclick={() => handleRefresh(true)}
          disabled={loading || verifying}
          class="px-3.5 py-1.5 rounded-full border border-black/10 bg-surface hover:bg-surface/80 text-xs font-mono text-foreground transition-all cursor-pointer disabled:opacity-50"
          title="Teste en direct l'éligibilité et le quota de chaque compte via agy"
        >
          {verifying && !verifyingProfile ? "Vérification..." : "Rafraîchir ↻"}
        </button>

        <button
          onclick={() => {
            showAddModal = true;
            newProfileName = !profiles.some((p: any) => p.name === "primary")
              ? "primary"
              : `profile-${displayProfileNames.length + 1}`;
          }}
          class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-mono font-medium shadow-retro-sm hover:bg-brand/90 transition-all cursor-pointer flex items-center gap-1.5"
        >
          <span>+ Ajouter un compte Google</span>
        </button>
      </div>
    </div>

    <!-- Add Profile Modal -->
    {#if showAddModal}
      <div class="retro-card p-6 bg-surface/90 rounded-2xl border-2 border-brand/30 space-y-4 shadow-retro">
        <div class="flex items-center justify-between border-b border-black/10 pb-3">
          <div class="flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-brand animate-ping"></span>
            <h3 class="font-display font-medium text-base text-foreground">
              Ajouter un compte Google au pool partagé
            </h3>
          </div>
          <button
            onclick={() => (showAddModal = false)}
            class="text-muted-foreground hover:text-foreground text-sm font-mono cursor-pointer"
          >
            ✕
          </button>
        </div>

        <p class="text-xs text-muted-foreground font-mono leading-relaxed">
          Ce compte sera stocké sur le volume persistant Kubernetes et automatiquement utilisé par l'agent IA de vos locataires pour absorber la charge et les quotas.
        </p>

        <div class="flex items-center gap-2">
          <input
            type="text"
            bind:value={newProfileName}
            placeholder="Nom du profil (ex: profile-3)"
            class="flex-1 px-4 py-2.5 rounded-lg border border-black/15 bg-card text-foreground font-mono text-xs outline-none focus:border-brand"
          />
          <button
            onclick={handleCreateProfile}
            disabled={!newProfileName.trim() || loading}
            class="px-5 py-2.5 rounded-lg bg-brand text-white text-xs font-mono font-medium hover:bg-brand/90 transition-all cursor-pointer disabled:opacity-50"
          >
            {loading ? "Création..." : "Créer et Connecter"}
          </button>
        </div>
      </div>
    {/if}

    <!-- Profiles Cards Grid -->
    {#if displayProfileNames.length === 0}
      <div class="retro-card p-10 bg-card rounded-2xl text-center space-y-3">
        <p class="font-display text-lg text-foreground">Aucun profil Google configuré</p>
        <p class="text-xs text-muted-foreground font-mono">
          Cliquez sur « + Ajouter un compte Google » pour connecter un compte éligible à Antigravity.
        </p>
      </div>
    {:else}
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        {#each displayProfileNames as profileName (profileName)}
          {@const profile = profiles.find((p: any) => p.name === profileName)}
          {@const health = profile?.health}
          {@const isInvalid =
            profile?.quotaStatus === "ineligible" ||
            profile?.quotaStatus === "error" ||
            profile?.isExpired}
          {@const isCheckingThis =
            verifying && (!verifyingProfile || verifyingProfile === profileName)}
          <div class="retro-card p-6 bg-card rounded-2xl flex flex-col justify-between space-y-6">
            <div class="space-y-4">
              <div class="flex items-center justify-between gap-2">
                <span class="font-display text-lg capitalize font-medium text-foreground">
                  Profil {profileName}
                </span>
                {#if isCheckingThis}
                  <span class="px-2.5 py-0.5 rounded-full border border-brand/20 bg-brand/10 text-brand text-[11px] font-mono flex items-center gap-1.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-brand animate-ping"></span>
                    Vérification...
                  </span>
                {:else if profile?.quotaStatus === "ineligible"}
                  <span
                    class="px-2.5 py-0.5 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-700 text-[11px] font-mono flex items-center gap-1.5"
                    title={health?.error || "Compte non éligible"}
                  >
                    <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                    Non éligible
                  </span>
                {:else if profile?.quotaStatus === "error"}
                  <span
                    class="px-2.5 py-0.5 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-700 text-[11px] font-mono flex items-center gap-1.5"
                    title={health?.error || "Erreur de vérification"}
                  >
                    <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                    Erreur
                  </span>
                {:else if profile?.quotaStatus === "throttled"}
                  <span
                    class="px-2.5 py-0.5 rounded-full border border-amber-500/20 bg-amber-500/10 text-amber-700 text-[11px] font-mono flex items-center gap-1.5"
                    title="Google quota atteint · Cooldown actif"
                  >
                    <span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                    Quota Cooldown
                  </span>
                {:else if profile?.hasToken && !profile.isExpired && health?.status === "ok"}
                  <span class="px-2.5 py-0.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-700 text-[11px] font-mono flex items-center gap-1.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                    Vérifié & Prêt
                  </span>
                {:else if profile?.hasToken && !profile.isExpired}
                  <span
                    class="px-2.5 py-0.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-700 text-[11px] font-mono flex items-center gap-1.5"
                    title="Cliquez sur Rafraîchir ou Tester pour vérifier l'éligibilité en direct"
                  >
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                    Actif (non vérifié)
                  </span>
                {:else if profile?.isExpired}
                  <span class="px-2.5 py-0.5 rounded-full border border-rose-500/20 bg-rose-500/10 text-rose-700 text-[11px] font-mono flex items-center gap-1.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                    Expiré
                  </span>
                {:else}
                  <span class="px-2.5 py-0.5 rounded-full border border-black/10 bg-surface text-muted-foreground text-[11px] font-mono">
                    Non configuré
                  </span>
                {/if}
              </div>

              <div class="space-y-1 text-xs">
                <div class="text-muted-foreground font-mono">Compte Google :</div>
                <div class="font-medium text-foreground font-mono truncate">
                  {profile?.email || "Aucun compte associé"}
                </div>
              </div>

              {#if health?.error}
                <div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-800 text-[11px] font-mono leading-relaxed">
                  ⚠️ {health.error}
                  {#if health.checkedAt}
                    <span class="block text-[10px] text-rose-700/70 mt-1">
                      Vérifié à {formatCheckedAt(health.checkedAt)}
                    </span>
                  {/if}
                </div>
              {:else if health?.status === "ok" && health?.checkedAt}
                <div class="text-[10px] font-mono text-emerald-700/80">
                  ✓ Compte testé avec succès à {formatCheckedAt(health.checkedAt)}
                </div>
              {/if}

              <!-- Quota Telemetry -->
              <div class="grid grid-cols-2 gap-2 p-3 rounded-xl bg-surface/50 border border-black/5 text-xs font-mono">
                <div>
                  <span class="text-muted-foreground block text-[10px]">Prompts traités :</span>
                  <span class="font-semibold text-foreground">{profile?.turnsCount || 0} turns</span>
                </div>
                <div>
                  <span class="text-muted-foreground block text-[10px]">Failover auto :</span>
                  {#if isInvalid}
                    <span class="text-rose-700 font-semibold">Ignoré (invalide)</span>
                  {:else if !profile?.hasToken}
                    <span class="text-muted-foreground font-semibold">Inactif</span>
                  {:else if profile?.quotaStatus === "throttled"}
                    <span class="text-amber-700 font-semibold">En pause (429)</span>
                  {:else}
                    <span class="text-emerald-700 font-semibold">Activé</span>
                  {/if}
                </div>
              </div>

              <p class="text-xs text-muted-foreground leading-relaxed">
                {profileName === "primary"
                  ? "Profil principal utilisé par défaut pour les générations de code et les projets Studio."
                  : profileName === "secondary"
                  ? "Profil de secours pour basculer automatiquement en cas de limitation de quota Google."
                  : `Profil supplémentaire pour étendre le quota global du pool de génération.`}
              </p>
            </div>

            <div class="pt-4 border-t border-black/10 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <button
                    onclick={() => handleStartAuth(profileName)}
                    disabled={loading || verifying || deletingProfile === profileName}
                    class="px-3.5 py-2 rounded-full border border-black/10 bg-surface hover:bg-surface/80 text-xs font-mono font-medium transition-all cursor-pointer disabled:opacity-50"
                  >
                    {profile?.hasToken ? "Reconnecter" : "Connecter Google"}
                  </button>

                  {#if profile?.hasToken}
                    <button
                      onclick={() => handleRefresh(true, profileName)}
                      disabled={loading || verifying || deletingProfile === profileName}
                      class="px-3 py-2 rounded-full border border-black/10 bg-surface hover:bg-surface/80 text-xs font-mono text-muted-foreground hover:text-foreground transition-all cursor-pointer disabled:opacity-50"
                      title="Tester ce compte en direct"
                    >
                      {isCheckingThis ? "..." : "Tester"}
                    </button>
                  {/if}
                </div>

                {#if confirmDeleteProfile === profileName}
                  <div class="flex items-center gap-1.5">
                    <button
                      onclick={() => handleDeleteProfile(profileName)}
                      disabled={deletingProfile === profileName}
                      class="px-3 py-1.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-mono font-medium transition-all cursor-pointer disabled:opacity-50"
                    >
                      {deletingProfile === profileName ? "Suppression..." : "Confirmer"}
                    </button>
                    <button
                      onclick={() => (confirmDeleteProfile = null)}
                      disabled={deletingProfile === profileName}
                      class="px-2.5 py-1.5 rounded-full border border-black/10 bg-surface text-xs font-mono text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Annuler
                    </button>
                  </div>
                {:else}
                  <button
                    onclick={() => (confirmDeleteProfile = profileName)}
                    disabled={loading || verifying || deletingProfile !== null}
                    class="px-3 py-2 rounded-full border border-rose-500/20 bg-rose-500/5 hover:bg-rose-500/15 text-rose-700 text-xs font-mono font-medium transition-all cursor-pointer disabled:opacity-50"
                  >
                    Supprimer
                  </button>
                {/if}
              </div>

              <div class="text-[10px] font-mono text-muted-foreground text-right">
                /data/profiles/{profileName}
              </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Active OAuth Modal Overlay -->
    {#if activeAuthProfile}
      <div
        class="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Connexion Google"
      >
        <div class="retro-card w-full max-w-xl p-6 md:p-8 bg-card rounded-2xl space-y-6 border-2 border-brand/30 shadow-2xl max-h-[90vh] overflow-y-auto">
          <div class="flex items-center justify-between border-b border-black/10 pb-4">
            <div class="flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full bg-brand animate-pulse"></span>
              <h2 class="font-display text-lg font-medium text-foreground">
                Connexion Google — profil [{activeAuthProfile}]
              </h2>
            </div>
            <button
              onclick={() => {
                activeAuthProfile = null;
                authUrl = null;
                authCode = "";
              }}
              class="text-muted-foreground hover:text-foreground text-sm font-mono cursor-pointer"
            >
              Annuler ✕
            </button>
          </div>

          {#if error}
            <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-800 text-xs font-mono">
              ⚠️ {error}
            </div>
          {/if}

          {#if loading && !authUrl}
            <div class="flex items-center gap-2.5 py-4 text-xs font-mono text-muted-foreground">
              <div class="w-4 h-4 border-2 border-brand border-t-transparent rounded-full animate-spin"></div>
              <span>Génération du lien de connexion Google...</span>
            </div>
          {:else if authUrl}
            <div class="space-y-4 text-xs font-mono">
              <div class="p-4 rounded-xl bg-surface/70 border border-black/10 space-y-2.5">
                <div class="font-semibold text-foreground">Étape 1 : Ouvrez le lien d'autorisation Google</div>
                <p class="text-muted-foreground leading-relaxed">
                  Connectez-vous au compte Google souhaité, autorisez l'accès à Google Cloud / Gemini, puis copiez le code affiché.
                </p>
                <a
                  href={authUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-brand text-white font-medium shadow-retro-sm hover:bg-brand/90 transition-all text-xs"
                >
                  <span>Ouvrir Google Login ↗</span>
                </a>
              </div>

              <div class="p-4 rounded-xl bg-surface/70 border border-black/10 space-y-3">
                <div class="font-semibold text-foreground">Étape 2 : Collez le code d'autorisation</div>
                <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="text"
                    bind:value={authCode}
                    placeholder="Collez le code Google (4/0A...)"
                    class="flex-1 px-4 py-2.5 rounded-lg border border-black/15 bg-card text-foreground placeholder:text-muted-foreground/50 focus:border-brand outline-none"
                  />
                  <button
                    onclick={handleFinishAuth}
                    disabled={!authCode.trim() || loading}
                    class="px-5 py-2.5 rounded-lg bg-brand text-white font-medium hover:bg-brand/90 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {loading ? "Validation..." : "Valider"}
                  </button>
                </div>
              </div>
            </div>
          {:else}
            <div class="py-4 text-xs font-mono text-muted-foreground space-y-3">
              <p>Impossible de récupérer le lien d'autorisation.</p>
              <button
                onclick={() => activeAuthProfile && handleStartAuth(activeAuthProfile)}
                class="px-4 py-2 rounded-full border border-black/10 bg-surface hover:bg-surface/80 text-foreground cursor-pointer"
              >
                Réessayer
              </button>
            </div>
          {/if}
        </div>
      </div>
    {/if}

    <!-- CLI Instructions Callout -->
    <div class="p-6 rounded-2xl bg-surface/50 border border-black/10 space-y-3 text-xs font-mono">
      <div class="flex items-center gap-2 font-semibold text-foreground">
        <svg class="w-4 h-4 text-brand" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
        </svg>
        <span>Alternative en ligne de commande (Terminal CLI)</span>
      </div>
      <p class="text-muted-foreground leading-relaxed">
        Vous pouvez également authentifier directement les profils depuis votre terminal avec le script fourni :
      </p>
      <div class="p-3 rounded-lg bg-card border border-black/10 select-all overflow-x-auto text-[11px]">
        <code>./scripts/auth_cluster_profile.sh primary</code>
      </div>
      <div class="p-3 rounded-lg bg-card border border-black/10 select-all overflow-x-auto text-[11px]">
        <code>./scripts/auth_cluster_profile.sh secondary --import-local</code>
      </div>
    </div>
  </main>
</div>
