import { Empty, useTitle } from '../components/shell';
import { Link } from '../lib/router';

export function NotFoundPage() {
  useTitle('Not found');
  return (
    <Empty title="Nothing here" text="This page does not exist, or it is not visible to you.">
      <Link to="/" className="btn main">
        Go to Home
      </Link>
    </Empty>
  );
}
