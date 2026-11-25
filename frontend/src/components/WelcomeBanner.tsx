import { Upload } from "lucide-react";

import bannerLight from "../../src/assets/welcome-light.svg";
import bannerDark from "../../src/assets/welcome-dark.svg";

interface WelcomeBannerProps {
  name?: string;
  onUploadClick?: () => void;
}

export const WelcomeBanner = ({ name, onUploadClick }: WelcomeBannerProps) => (
  <section
    aria-label="Welcome"
    className="relative isolate overflow-hidden border border-line shadow-xl shadow-brand-blue/10 dark:shadow-black/40"
  >
    <img src={bannerLight} alt="" aria-hidden className="absolute inset-0 -z-10 size-full object-cover dark:hidden" />
    <img src={bannerDark} alt="" aria-hidden className="absolute inset-0 -z-10 hidden size-full object-cover dark:block" />

    <div className="flex min-h-56 flex-col justify-center gap-4 px-6 py-8 sm:px-10 md:min-h-64">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
          Welcome back
          {name && (
            <>
              ,{" "}
              <span className="bg-linear-to-r from-brand-blue to-brand-violet bg-clip-text text-transparent dark:from-brand-cyan dark:to-brand-violet">
                {name}
              </span>
            </>
          )}
          !
        </h1>
        <p className="max-w-md text-sm text-ink-muted sm:text-base">
          Your files are synced and ready. Pick up where you left off or drop something new into your space.
        </p>
      </div>

      <button
        onClick={onUploadClick}
        className="inline-flex w-fit items-center gap-2 rounded-xl bg-brand-blue px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand-blue/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        <Upload className="size-4" /> Upload files
      </button>
    </div>
  </section>
);