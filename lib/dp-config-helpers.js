/**
 * Shared Decision Point (DP 1-4) & DP Staff Assignment Helpers
 * Menjaga UUID DecisionPoint tetap utuh saat konfigurasi alur disimpan ulang,
 * sehingga penugasan Panitia Pos DP (UserEvent.assignedDpId) dan journey peserta tidak pernah ter-reset.
 */

export function inferDecisionPointCode(dp) {
  const rawCode = String(dp?.code || '').toUpperCase().trim();
  if (rawCode && rawCode !== 'CUSTOM_POS') return rawCode;
  const lower = String(dp?.name || '').toLowerCase();
  if (lower.includes('dokumen') || lower.includes('berkas')) return 'DOC_CHECK';
  if (lower.includes('photo')) return 'PHOTOSHOOT';
  if (lower.includes('persiapan') || lower.includes('pemanasan') || lower.includes('warm')) return 'FINAL_PREP';
  if (lower.includes('panggung pbb') || (lower.includes('lapangan') && lower.includes('pbb'))) return 'STAGE_PBB';
  if (lower.includes('varfor') || lower.includes('variasi') || lower.includes('formasi')) return 'STAGE_VARFOR';
  if (lower.includes('panggung') || lower.includes('arena')) return 'STAGE_PERFORMANCE';
  return rawCode || 'FINAL_PREP';
}

export async function resolveDecisionPointId(prismaClient, eventId, assignedDpId) {
  const dps = await prismaClient.decisionPoint.findMany({
    where: { eventId },
    orderBy: { orderIndex: 'asc' },
  });
  if (dps.length === 0) return null;

  if (assignedDpId !== undefined && assignedDpId !== null && String(assignedDpId).trim() !== '') {
    const byId = dps.find((d) => String(d.id) === String(assignedDpId));
    if (byId) return byId.id;

    const num = Number(assignedDpId);
    if (!Number.isNaN(num) && num >= 1) {
      const byOrder = dps.find((d) => Number(d.orderIndex) === num);
      if (byOrder) return byOrder.id;
      if (dps[num - 1]) return dps[num - 1].id;
    }
  }

  return dps[0].id;
}

export async function assertUniqueDpStaffSlot(
  prismaClient,
  eventId,
  resolvedDpId,
  { excludeStaffId = null, excludeUserId = null } = {}
) {
  if (!resolvedDpId) return;
  const existing = await prismaClient.userEvent.findFirst({
    where: {
      eventId,
      role: 'PANITIA_DP',
      isActive: true,
      assignedDpId: resolvedDpId,
      ...(excludeStaffId ? { id: { not: excludeStaffId } } : {}),
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
    },
    include: {
      user: { select: { fullName: true, email: true } },
      assignedDp: { select: { orderIndex: true, name: true } },
    },
  });

  if (existing) {
    const posNum = existing.assignedDp?.orderIndex
      ? `Pos ${String(existing.assignedDp.orderIndex).padStart(2, '0')}`
      : 'Pos DP ini';
    const holderName = existing.user?.fullName || existing.user?.email || 'petugas lain';
    const err = new Error(
      `${posNum} sudah diisi oleh petugas "${holderName}". Setiap Pos DP hanya dapat ditugaskan ke 1 petugas.`
    );
    err.status = 409;
    throw err;
  }
}

export async function syncDecisionPointsTransaction(prismaClient, targetEventId, dpsList) {
  return await prismaClient.$transaction(
    async (tx) => {
      const existingDps = await tx.decisionPoint.findMany({
        where: { eventId: targetEventId },
        orderBy: { orderIndex: 'asc' },
      });

      const existingById = new Map(existingDps.map((d) => [String(d.id), d]));
      const hasAnyIdMatch = dpsList.some((dp) => dp?.id !== undefined && existingById.has(String(dp.id)));

      const usedExistingIds = new Set();
      const targetIdsPerInput = dpsList.map((dp, idx) => {
        if (hasAnyIdMatch) {
          const key = dp?.id !== undefined ? String(dp.id) : '';
          if (key && existingById.has(key) && !usedExistingIds.has(key)) {
            usedExistingIds.add(key);
            return key;
          }
          return null;
        }

        if (existingDps[idx]) {
          const fallbackId = String(existingDps[idx].id);
          usedExistingIds.add(fallbackId);
          return fallbackId;
        }
        return null;
      });

      const keptDps = existingDps.filter((d) => usedExistingIds.has(String(d.id)));
      const removedDps = existingDps.filter((d) => !usedExistingIds.has(String(d.id)));
      const removedIds = removedDps.map((d) => d.id);

      // Catat staf DP yang pos-nya dihapus agar tetap terhubung ke pos yang tersisa (tidak jatuh jadi null)
      let staffToReassign = [];
      if (removedIds.length > 0) {
        const removedOrderById = new Map(removedDps.map((d) => [d.id, d.orderIndex]));
        const affected = await tx.userEvent.findMany({
          where: {
            eventId: targetEventId,
            role: 'PANITIA_DP',
            assignedDpId: { in: removedIds },
          },
          select: { id: true, assignedDpId: true },
        });
        staffToReassign = affected.map((ue) => ({
          id: ue.id,
          oldOrderIndex: removedOrderById.get(ue.assignedDpId) || 1,
        }));

        await tx.decisionPoint.deleteMany({
          where: { id: { in: removedIds } },
        });
      }

      // Bebaskan unique index (eventId, orderIndex) sebelum update urutan baru
      for (let i = 0; i < keptDps.length; i += 1) {
        await tx.decisionPoint.update({
          where: { id: keptDps[i].id },
          data: { orderIndex: -10000 - i },
        });
      }

      const finalDps = [];
      for (let idx = 0; idx < dpsList.length; idx += 1) {
        const dp = dpsList[idx];
        const existingId = targetIdsPerInput[idx];
        const payload = {
          orderIndex: idx + 1,
          code: inferDecisionPointCode(dp),
          name: dp.name,
          capacityLimit: 1,
          isActive: true,
        };

        if (existingId) {
          const updated = await tx.decisionPoint.update({
            where: { id: existingId },
            data: payload,
          });
          finalDps.push(updated);
        } else {
          const created = await tx.decisionPoint.create({
            data: {
              eventId: targetEventId,
              ...payload,
            },
          });
          finalDps.push(created);
        }
      }

      if (staffToReassign.length > 0 && finalDps.length > 0) {
        for (const item of staffToReassign) {
          const replacement =
            finalDps.find((d) => d.orderIndex === item.oldOrderIndex) || finalDps[0];
          await tx.userEvent.update({
            where: { id: item.id },
            data: { assignedDpId: replacement.id },
          });
        }
      }

      return finalDps;
    },
    { maxWait: 10000, timeout: 25000 }
  );
}

