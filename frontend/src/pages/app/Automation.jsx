import { useAccount } from 'wagmi';
import AppHeader from '../../components/app/AppHeader';
import BurnerManager from '../../components/app/BurnerManager';
import { useBurner } from '../../hooks/useBurner';

/**
 * Automation.
 *
 * The burner wallet is the entire basis for unattended work, so it gets a page
 * of its own rather than being a subsection of something else. Everything an
 * owner needs to do to it — create, recover, fund, sweep, freeze and delete —
 * lives here, along with the API keys that act through it.
 */
export default function Automation() {
  const { address, isConnected } = useAccount();
  const burnerApi = useBurner(isConnected ? address : null);

  return (
    <>
      <AppHeader
        title="Automation"
        subtitle="The signing wallet behind unattended invoicing, and the capped keys that act through it."
      />
      {isConnected ? (
        <BurnerManager wallet={address} burnerApi={burnerApi} />
      ) : (
        <div className="panel px-8 py-16 text-center">
          <p className="text-[13px] text-quiet">
            Connect a wallet to create and manage its automation.
          </p>
        </div>
      )}
    </>
  );
}
