import { AppLayout } from "@/components/layout/AppLayout";
import { GoogleChromeController } from "@/components/GoogleChromeController";

export function GoogleChromeTabContent() {
  return (
    <div className="h-[calc(100vh-190px)] min-h-[300px] w-full">
      <GoogleChromeController />
    </div>
  );
}

export function GoogleChromePage() {
  return (
    <AppLayout>
      <div className="h-full min-h-0 w-full">
        <GoogleChromeController />
      </div>
    </AppLayout>
  );
}
