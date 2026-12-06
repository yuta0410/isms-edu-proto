/**
 * 証跡 PDF（受講記録の証明・実施報告）のスナップショットの形（T15）。
 * 発行した時点のデータをこの形で evidence_reports.snapshot に凍結し、PDF はこれだけから作る
 * （同じスナップショットからは同じ PDF ができる＝再ダウンロードしてもハッシュ値が変わらない）。
 */
export interface EvidenceFilters {
  /** 配信日の範囲（日本時間の日付 YYYY-MM-DD） */
  from: string;
  to: string;
  /** 教材（courses.id）で絞る。null はすべて */
  courseId: string | null;
  /** グループ（groups.id）で絞る（発行時点の所属）。null はすべて */
  groupId: string | null;
}

export interface EvidenceSnapshot {
  format: 1;
  report_no: string;
  title: string;
  company: string;
  /** 発行日時（ISO 文字列） */
  issued_at: string;
  issued_by: string;
  period_label: string;
  filter_labels: { course: string; group: string };
  pass_rate: number;
  /** 検証ページの URL（QR コードに入れる） */
  verify_url: string;
  summary: {
    targets: number;
    completed: number;
    passed: number;
    /** 修了者の平均点（修了者がいなければ null） */
    avg_score: number | null;
    /** 修了者の平均学習時間（分） */
    avg_study_minutes: number | null;
  };
  courses: {
    title: string;
    scope_label: string;
    used_versions: number[];
    versions: {
      no: number; status: string; approved_at: string | null; supervision: string; change_note: string; content_sha256: string | null;
      /** 標準教材：自社の承認（日時・承認者。0021）。承認していない版は null。自社教材・監修教材は省く */
      company_approval?: { approved_at: string; approved_by: string } | null;
    }[];
  }[];
  deliveries: {
    title: string;
    course_title: string;
    version_no: number;
    distributed_at: string;
    due_on: string;
    groups: string;
    targets: number;
    completed: number;
    mails: { delivery: number; auto_reminder: number; manual_reminder: number; failed: number };
    last_reminded_at: string | null;
  }[];
  learners: {
    name: string;
    department: string;
    course_title: string;
    version_no: number;
    status: "not_started" | "in_progress" | "completed";
    completed_at: string | null;
    score: number | null;
    passed: boolean | null;
    attempts: number;
    study_minutes: number;
  }[];
}
