import { AppLayout } from "@/components/layout/AppLayout";
import { GoogleChromeController } from "@/components/GoogleChromeController";

export function GoogleChromeTabContent() {
  return (
    <div className="min-h-full w-full">
      <GoogleChromeController />
    </div>
  );
}

export function GoogleChromePage() {
  return (
    <AppLayout>
      <div className="min-h-full w-full">
        <GoogleChromeController />
      </div>
    </AppLayout>
  );
}
