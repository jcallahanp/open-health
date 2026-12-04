// Values not in wrangler.jsonc: the owner's secret and the local-only auth skip.
interface Env {
	OWNER_PASSPHRASE?: string;
	LOCAL_NO_AUTH?: string;
}
