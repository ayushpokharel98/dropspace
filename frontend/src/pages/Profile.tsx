import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  Cloud,
  ImagePlus,
  Loader,
  Loader2,
  Mail,
  Save,
  ShieldCheck,
  UserRound,
  XCircle,
} from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import Navbar from "../components/Navbar";
import { useAuth } from "../contexts/AuthContext";
import {
  updateCurrentUser,
  uploadProfilePicture,
  sendVerificationMail as APISendVerification,
} from "../../services/AuthService";
import type { EmailValues, UserDetail } from "../../types/Auth";
import { useToast } from "../contexts/ToastContext";
import type { ToastType } from "../../types/Toast";
import type { LocationStateType } from "../../types/Normal";

type ProfileForm = Pick<
  UserDetail,
  "username" | "email" | "first_name" | "last_name" | "gender" | "dob"
>;
const dateLabel = (date?: string | null) =>
  date ? new Date(date).toLocaleDateString() : "—";

export default function Profile() {
  const { user, updateUser } = useAuth();
  const { success, error: showError } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<ProfileForm>({
    username: "",
    email: "",
    first_name: "",
    last_name: "",
    gender: "",
    dob: null,
  });
  const [busy, setBusy] = useState(false);
  const [isVerificationSubmitting, setIsVerificationSubmitting] =
    useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [imageVersion, setImageVersion] = useState(Date.now());
  const location = useLocation();
  const {show} = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (user)
      setForm({
        username: user.username,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        gender: user.gender || "",
        dob: user.dob,
      });
  }, [user]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  useEffect(() => {
    const state = location.state as LocationStateType | null;

    if (!state) return;

    const toastEntry = Object.entries(state).find(
      ([key, value]) =>
        ["success", "error"].includes(key) && typeof value === "string",
    );

    if (!toastEntry) return;

    const [type, message] = toastEntry;

    show(type as ToastType, message);

    navigate(location.pathname + location.search, {
      replace: true,
      state: null,
    });
  }, [location.state, location.pathname, location.search, navigate, show]);

  function field<K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setMessage("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user?.is_verified) {
      showError("Please verify your email first!");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      updateUser(await updateCurrentUser({ ...form, dob: form.dob || null }));
      setError(false);
      setMessage("Your profile has been saved.");
    } catch (e: unknown) {
      const data = (
        e as {
          response?: {
            data?: { detail?: string; username?: string[]; email?: string[] };
          };
        }
      ).response?.data;
      setError(true);
      setMessage(
        data?.detail ||
          data?.username?.[0] ||
          data?.email?.[0] ||
          "Unable to save profile. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function picture(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError(true);
      setMessage("Please select a JPEG, PNG or WebP image.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError(true);
      setMessage("The picture must be 20 MiB or smaller.");
      return;
    }
    setUploading(true);
    setMessage("");
    const local = URL.createObjectURL(file);
    setPreview(local);
    try {
      const updatedUser = await uploadProfilePicture(file);

      updateUser(updatedUser);
      setImageVersion(Date.now());
      setPreview(null);

      setError(false);
      setMessage("Profile picture updated.");
    } catch {
      setPreview(null);
      setError(true);
      setMessage("Picture upload failed. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  const initials =
    (
      (user?.first_name?.[0] || "") + (user?.last_name?.[0] || "")
    ).toUpperCase() ||
    user?.username?.[0]?.toUpperCase() ||
    "U";
  const image =
    preview ||
    (user?.profile_picture
      ? `${user.profile_picture}?v=${imageVersion}`
      : null);

  const sendVerificationMail = async () => {
    try {
      setIsVerificationSubmitting(true);
      await APISendVerification({ email: user?.email as string });
      success("Verification link has been sent to your email!");
    } catch {
      showError(
        "We can't send verification links right now, please try again later!",
      );
    } finally {
      setIsVerificationSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <Navbar />
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
        <div className="mb-7 flex items-center gap-3">
          <Link
            to="/"
            aria-label="Back to files"
            className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-ink-muted hover:text-ink"
          >
            <ChevronLeft className="size-5" />
          </Link>
          <div>
            <p className="text-sm text-ink-muted">Your account</p>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
              Profile settings
            </h1>
          </div>
        </div>
        <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="space-y-4">
            <section className="overflow-hidden rounded-2xl border border-line bg-raised">
              <div className="h-24 bg-linear-to-r from-brand-cyan/30 via-brand-blue/25 to-brand-violet/30" />
              <div className="-mt-12 flex flex-col items-center px-5 pb-6 text-center">
                <div className="relative grid size-24 place-items-center overflow-hidden rounded-3xl border-4 border-raised bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-3xl font-bold text-white shadow-lg">
                  {image ? (
                    <img
                      src={image}
                      alt="Profile"
                      className="size-full object-cover"
                    />
                  ) : (
                    initials
                  )}
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    aria-label="Change profile photo"
                    disabled={uploading}
                    className="absolute bottom-1 right-1 grid size-8 place-items-center rounded-lg bg-raised text-ink shadow"
                  >
                    <ImagePlus className="size-4" />
                  </button>
                </div>
                <input
                  ref={inputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={picture}
                  className="hidden"
                />
                <h2 className="mt-4 text-lg font-semibold">
                  {user?.full_name || user?.username}
                </h2>
                <p className="mt-1 text-sm text-ink-muted">@{user?.username}</p>
                <span className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs text-ink-muted">
                  <Cloud className="size-3.5 text-accent" /> DropSpace member
                </span>
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  disabled={uploading}
                  className="mt-4 text-sm font-semibold text-accent hover:underline"
                >
                  {uploading ? "Uploading…" : "Update profile picture"}
                </button>
                <p className="mt-1 text-xs text-ink-muted">
                  JPEG, PNG or WebP · up to 20 MiB
                </p>
              </div>
            </section>
            <section className="rounded-2xl border border-line bg-raised p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="size-4 text-accent" /> Account details
              </h3>
              <div className="mt-4 flex justify-between gap-3 text-sm">
                <span className="text-ink-muted">Email verification</span>
                <span
                  className={
                    user?.is_verified ? "text-emerald-500" : "text-amber-500"
                  }
                >
                  {user?.is_verified ? "Verified" : "Unverified"}
                </span>
              </div>
              {!user?.is_verified && (
                <div
                  className="text-emerald-500 underline font-semibold text-xs text-right w-full hover:cursor-pointer flex justify-end items-center"
                  onClick={sendVerificationMail}
                >
                  {!isVerificationSubmitting && <p>Verify your email</p>}
                  {isVerificationSubmitting && (
                    <Loader className="animate-spin" />
                  )}
                </div>
              )}
              <div className="mt-3 flex justify-between gap-3 text-sm">
                <span className="text-ink-muted">Member since</span>
                <span>{dateLabel(user?.date_joined)}</span>
              </div>
            </section>
          </aside>
          <section className="min-w-0 rounded-2xl border border-line bg-raised">
            <header className="border-b border-line px-5 py-5 sm:px-7">
              <h2 className="text-lg font-semibold">Personal information</h2>
              <p className="mt-1 text-sm text-ink-muted">
                Edit the details associated with your account.
              </p>
            </header>
            <form onSubmit={save} className="space-y-6 p-5 sm:p-7">
              {message && (
                <div
                  role={error ? "alert" : "status"}
                  className={
                    error
                      ? "rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500"
                      : "rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-600"
                  }
                >
                  {error ? (
                    <XCircle className="mr-2 inline size-4" />
                  ) : (
                    <CheckCircle2 className="mr-2 inline size-4" />
                  )}
                  {message}
                </div>
              )}
              <div className="grid gap-5 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">
                    First name
                  </span>
                  <span className="relative block">
                    <UserRound className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                    <input
                      required
                      maxLength={25}
                      value={form.first_name}
                      onChange={(e) => field("first_name", e.target.value)}
                      autoComplete="given-name"
                      className="w-full rounded-xl border border-line bg-surface py-3 pl-10 pr-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                  </span>
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">
                    Last name
                  </span>
                  <span className="relative block">
                    <UserRound className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                    <input
                      required
                      maxLength={25}
                      value={form.last_name}
                      onChange={(e) => field("last_name", e.target.value)}
                      autoComplete="family-name"
                      className="w-full rounded-xl border border-line bg-surface py-3 pl-10 pr-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                  </span>
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">
                    Username
                  </span>
                  <span className="relative block">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted">
                      @
                    </span>
                    <input
                      required
                      minLength={2}
                      maxLength={20}
                      value={form.username}
                      onChange={(e) => field("username", e.target.value)}
                      autoComplete="username"
                      className="w-full rounded-xl border border-line bg-surface py-3 pl-9 pr-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                  </span>
                  <span className="mt-1 block text-xs text-ink-muted">
                    2–20 characters
                  </span>
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">
                    Email address
                  </span>
                  <span className="relative block">
                    <Mail className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                    <input
                      required
                      type="email"
                      value={form.email}
                      onChange={(e) => field("email", e.target.value)}
                      autoComplete="email"
                      className="w-full rounded-xl border border-line bg-surface py-3 pl-10 pr-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                  </span>
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">Gender</span>
                  <select
                    value={form.gender}
                    onChange={(e) => field("gender", e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface px-3.5 py-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="">Prefer not to say</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="not specified">Not specified</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium">
                    Date of birth
                  </span>
                  <span className="relative block">
                    <CalendarDays className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                    <input
                      type="date"
                      max={new Date().toISOString().slice(0, 10)}
                      value={form.dob || ""}
                      onChange={(e) => field("dob", e.target.value)}
                      className="w-full rounded-xl border border-line bg-surface py-3 pl-10 pr-3 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                  </span>
                </label>
              </div>
              <div className="flex flex-col-reverse gap-3 border-t border-line pt-5 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-ink-muted">
                  Changes are saved to your DropSpace account.
                </p>
                <button
                  type="submit"
                  disabled={busy || uploading}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-blue/20 hover:brightness-110 disabled:opacity-60"
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Save className="size-4" />
                  )}
                  {busy ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
