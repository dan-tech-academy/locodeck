import { FormatIcu } from "@tolgee/format-icu";
import { BackendFetch, T, Tolgee, TolgeeProvider, useTolgee, useTranslate } from "@tolgee/react";

const tolgee = Tolgee()
  .use(BackendFetch({ prefix: "https://strings.example.com/app" }))
  .use(FormatIcu())
  .init({ language: "en", fallbackLanguage: "en" });

function Page() {
  const { t } = useTranslate();
  const { changeLanguage } = useTolgee();
  return (
    <main>
      <h1>{t("title", { name: "Ana" })}</h1>
      <p>{t("files", { count: 3 })}</p>
      <p>
        <T keyName="terms" params={{ a: <a href="/terms" /> }} />
      </p>
      <button onClick={() => changeLanguage("vi")}>Tiếng Việt</button>
    </main>
  );
}

export const App = () => (
  <TolgeeProvider tolgee={tolgee}>
    <Page />
  </TolgeeProvider>
);
