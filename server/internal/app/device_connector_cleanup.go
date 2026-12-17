package app

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// DEV-DC03-S4（docs/45 §4.6、§6.8）：设备连接器保留期清理。
// 快照过期回收 asset + 行；命令终态 30 天；租约终态 90 天；target_request 过期置 expired、终态 24h 删除；
// 每批 LIMIT 500。StartDeviceConnectorCleanup 是 1h 一次的后台 goroutine 挂点；
// 如后续接入既有每日清理任务，直接调用 purgeDeviceConnectorData 即可。

// StartDeviceConnectorCleanup 启动设备连接器清理循环（随 ctx 取消退出）。
func (s *Server) StartDeviceConnectorCleanup(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		s.purgeDeviceConnectorData(ctx)
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.purgeDeviceConnectorData(ctx)
			}
		}
	}()
}

// purgeDeviceConnectorData 串行回收快照 / 命令 / 租约 / 目标请求。
func (s *Server) purgeDeviceConnectorData(ctx context.Context) {
	s.purgeDeviceSnapshots(ctx)
	s.purgeDeviceCommands(ctx)
	s.purgeDeviceGrants(ctx)
	s.purgeDeviceTargetRequests(ctx)
}

// purgeDeviceSnapshots 回收过期快照：先取 asset 路径与 ID，删快照行后删 asset 行并清理磁盘文件。
func (s *Server) purgeDeviceSnapshots(ctx context.Context) {
	rows, err := s.db.Query(ctx, `
		SELECT s.id::text, s.asset_id::text, a.storage_path
		FROM agent_device_snapshot s JOIN asset a ON a.id=s.asset_id
		WHERE s.expires_at < now() LIMIT 500`)
	if err != nil {
		return
	}
	type snapshotRef struct {
		id         uuid.UUID
		assetID    uuid.UUID
		storage    string
	}
	refs := []snapshotRef{}
	for rows.Next() {
		var id, assetID, storage string
		if err := rows.Scan(&id, &assetID, &storage); err != nil {
			continue
		}
		refs = append(refs, snapshotRef{id: uuid.MustParse(id), assetID: uuid.MustParse(assetID), storage: storage})
	}
	rows.Close()
	if len(refs) == 0 {
		return
	}
	snapshotIDs := make([]uuid.UUID, len(refs))
	assetIDs := make([]uuid.UUID, len(refs))
	for i, ref := range refs {
		snapshotIDs[i] = ref.id
		assetIDs[i] = ref.assetID
	}
	if _, err := s.db.Exec(ctx, `DELETE FROM agent_device_snapshot WHERE id = ANY($1)`, snapshotIDs); err != nil {
		return
	}
	if _, err := s.db.Exec(ctx, `DELETE FROM asset WHERE id = ANY($1)`, assetIDs); err != nil {
		return
	}
	for _, ref := range refs {
		removeAssetFiles(s.cfg.DataDir, ref.storage)
	}
}

// purgeDeviceCommands 回收终态超过 30 天的命令账本行。
func (s *Server) purgeDeviceCommands(ctx context.Context) {
	_, _ = s.db.Exec(ctx, `
		DELETE FROM agent_device_command
		WHERE state IN ('succeeded','failed','expired','cancelled')
		  AND created_at < now() - interval '30 days'
		LIMIT 500`)
}

// purgeDeviceGrants 回收终态超过 90 天的租约行。
func (s *Server) purgeDeviceGrants(ctx context.Context) {
	_, _ = s.db.Exec(ctx, `
		DELETE FROM agent_device_grant
		WHERE state IN ('revoked','expired')
		  AND created_at < now() - interval '90 days'
		LIMIT 500`)
}

// purgeDeviceTargetRequests 过期待确认目标请求置 expired；终态超过 24h 删除。
func (s *Server) purgeDeviceTargetRequests(ctx context.Context) {
	_, _ = s.db.Exec(ctx, `
		UPDATE agent_device_target_request SET state='expired', updated_at=now()
		WHERE state='pending' AND expires_at < now()`)
	_, _ = s.db.Exec(ctx, `
		DELETE FROM agent_device_target_request
		WHERE state IN ('expired','fulfilled','cancelled')
		  AND created_at < now() - interval '24 hours'
		LIMIT 500`)
}
