import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { EnvelopeSimple, XCircle } from '@phosphor-icons/react';
import { usePageTitle } from './hooks/usePageTitle';
import { api } from './services/api';
import { getErrorMessage } from './utils/errors';
import { startSession } from './utils/startSession';
import AuthCard from './layouts/AuthCard';
import { Button } from './components/ui';

/**
 * Where the link in a sign-up email lands.
 *
 * It waits for a press rather than confirming on load: mail scanners open
 * links by themselves, and that must not open an account for an address whose
 * owner never signed up.
 */
const ConfirmSignupPage = () => {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  usePageTitle('Confirm Email');

  const confirm = async () => {
    setIsLoading(true);
    try {
      const session = await api.signup.confirm(token);
      startSession(session, session.claimed_group_id ? `/groups/${session.claimed_group_id}` : '/');
    } catch (err) {
      setError(getErrorMessage(err) || 'Could not confirm your email. Please try again.');
      setIsLoading(false);
    }
  };

  if (error) {
    return (
      <AuthCard
        title="We couldn't confirm your email"
        centered
        mark={{
          tone: 'error',
          icon: <XCircle size={24} weight="fill" aria-hidden="true" />,
        }}
        subtitle={`${error} If you have already confirmed, sign in.`}
      >
        <div className="mt-8 flex flex-col gap-2.5">
          <Button variant="primary" block onClick={() => navigate('/login')} className="py-2.5 min-h-[42px]">
            Sign in
          </Button>
          <Button block onClick={() => setError('')} className="py-2.5 min-h-[42px]">
            Try again
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Finish signing up"
      centered
      mark={{
        tone: 'accent',
        icon: <EnvelopeSimple size={24} weight="fill" aria-hidden="true" />,
      }}
      subtitle="Confirm that this is your email address to open your Splitwiser account. If you didn't sign up, close this page."
    >
      <div className="mt-8">
        <Button variant="primary" block disabled={isLoading} onClick={confirm} className="py-2.5 min-h-[42px]">
          {isLoading ? 'Confirming…' : 'Confirm and sign in'}
        </Button>
      </div>
    </AuthCard>
  );
};

export default ConfirmSignupPage;
