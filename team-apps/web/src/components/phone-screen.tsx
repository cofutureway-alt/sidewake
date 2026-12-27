import { Icon } from './icon';

export type Screen = 'trust' | 'store' | 'add' | 'by-hand' | 'switch' | 'wifi';

/* What the person sees on the real phone, with a ring around the thing to tap.
   It repeats the written steps, so it is hidden from screen readers. */
export function PhoneScreen({ show, tunnel = 'Sidewake' }: { show: Screen; tunnel?: string }) {
  return (
    <div className="mock" key={show} aria-hidden="true">
      {show === 'trust' && (
        <div className="mock-alert">
          <strong>Trust This Computer?</strong>
          <p>Your settings and data will be accessible from this computer when connected.</p>
          <span className="tap">Trust</span>
          <span>Don’t Trust</span>
        </div>
      )}
      {show === 'store' && (
        <div className="mock-store">
          <i>
            <Icon name="network" size={36} />
          </i>
          <strong>AmneziaWG</strong>
          <span className="tap">Get</span>
          <b />
          <b />
          <b />
        </div>
      )}
      {(show === 'add' || show === 'by-hand') && (
        <>
          <h3>
            AmneziaWG
            <Icon name="plus" size={20} />
          </h3>
          <div className="mock-sheet">
            <span>Create from file or archive</span>
            <span className={show === 'add' ? 'tap' : ''}>Create from QR code</span>
            <span className={show === 'by-hand' ? 'tap' : ''}>Create from scratch</span>
          </div>
        </>
      )}
      {show === 'switch' && (
        <>
          <h3>AmneziaWG</h3>
          <div className="mock-row">
            {tunnel}
            <i className="mock-switch tap" />
          </div>
        </>
      )}
      {show === 'wifi' && (
        <>
          <h3>Wi-Fi</h3>
          <div className="mock-row">
            <Icon name="check" />
            Same as the server
          </div>
          <b />
          <b />
        </>
      )}
    </div>
  );
}
