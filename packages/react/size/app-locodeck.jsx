import { Locodeck, T, useLanguage, useT } from "@locodeck/react";

function Page() {
  const t = useT();
  const { setLanguage } = useLanguage();
  return (
    <main>
      <h1>{t("title", { name: "Ana" })}</h1>
      <p>{t("files", { count: 3 })}</p>
      <p>
        <T id="terms" components={{ a: <a href="/terms" /> }} />
      </p>
      <button onClick={() => setLanguage("vi")}>Tiếng Việt</button>
    </main>
  );
}

export const App = () => (
  <Locodeck from="https://strings.example.com/app" language="en" fallback="en">
    <Page />
  </Locodeck>
);
