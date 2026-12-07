'use client';

import { CreateStudioForm } from '@/components/studios/create-studio-form';
import { useSession } from '@/features/auth/use-session';
import { useStudios } from '@/features/studios/use-studios';

/** Страница создания студии (для пользователя без студии или создания новой). */
export default function NewStudioPage() {
  const { data: user } = useSession();
  const { data: studios } = useStudios();

  return (
    <div className="py-6">
      <CreateStudioForm hasStudios={(studios?.length ?? 0) > 0} userEmail={user?.email} />
    </div>
  );
}
