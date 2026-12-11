export function KomplyintBrand() {
  return (
    <div className="komp-auth-brand" data-testid="komplyint-brand">
      <img src={(process.env.NEXT_PUBLIC_BASE_PATH || "") + "/komplyint/logo.svg"}
        width={1088} height={783} alt="Komplyint" />
    </div>
  );
}
