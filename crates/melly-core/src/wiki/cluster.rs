//! Read bounded article clusters. Large uncompressed index blobs stay memory-mapped.
use anyhow::{Context, Result, bail, ensure};
use std::{borrow::Cow, io::Read};
use zim::Zim;

const MAX_DECOMPRESSED: u64 = 64 * 1024 * 1024;

pub(super) struct Cluster<'a> {
    bytes: Cow<'a, [u8]>,
    width: usize,
}

impl<'a> Cluster<'a> {
    pub fn open(archive: &'a Zim, cluster: u32) -> Result<Self> {
        let h = &archive.header;
        ensure!(
            cluster < h.cluster_count,
            "Archive cluster is out of bounds"
        );
        let offset = |n: u32| -> Result<u64> {
            let p = h.cluster_ptr_pos + u64::from(n) * 8;
            Ok(u64::from_le_bytes(
                archive.store.slice(p, 8)?.as_ref().try_into()?,
            ))
        };
        let start = offset(cluster)?;
        let end = if cluster + 1 == h.cluster_count {
            h.checksum_pos
        } else {
            offset(cluster + 1)?
        };
        ensure!(
            start < end && end <= h.checksum_pos,
            "Invalid cluster extent"
        );
        let flags = archive.store.slice(start, 1)?[0];
        ensure!(flags & 0xe0 == 0, "Unknown ZIM cluster flags");
        let width = if flags & 16 != 0 { 8 } else { 4 };
        let raw = match flags & 15 {
            0 | 1 => archive.store.slice(start + 1, end - start - 1)?,
            4 => {
                let decoder = xz2::stream::Stream::new_stream_decoder(128 * 1024 * 1024, 0)?;
                Cow::Owned(read_limited(xz2::read::XzDecoder::new_stream(
                    archive.store.reader(start + 1, end),
                    decoder,
                ))?)
            }
            5 => {
                let mut decoder = zstd::Decoder::new(archive.store.reader(start + 1, end))?;
                decoder.window_log_max(27)?;
                Cow::Owned(read_limited(decoder)?)
            }
            _ => bail!("Unsupported ZIM compression"),
        };
        Ok(Self { bytes: raw, width })
    }
    fn offset(&self, index: usize) -> Result<usize> {
        let begin = index
            .checked_mul(self.width)
            .context("Invalid blob offset")?;
        let bytes = self
            .bytes
            .get(begin..begin.checked_add(self.width).context("Invalid offset")?)
            .context("Invalid blob directory")?;
        Ok(if self.width == 8 {
            usize::try_from(u64::from_le_bytes(bytes.try_into()?))?
        } else {
            u32::from_le_bytes(bytes.try_into()?) as usize
        })
    }
    pub fn blob(&self, index: u32) -> Result<&[u8]> {
        let index = index as usize;
        let first = self.offset(0)?;
        ensure!(
            first % self.width == 0 && first <= self.bytes.len() && index + 1 < first / self.width,
            "Invalid blob index"
        );
        let start = self.offset(index)?;
        ensure!(start >= first, "Blob overlaps directory");
        self.bytes
            .get(start..self.offset(index + 1)?)
            .context("Invalid blob extent")
    }
}

fn read_limited(decoder: impl Read) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    decoder.take(MAX_DECOMPRESSED + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 <= MAX_DECOMPRESSED,
        "Compressed cluster exceeds the reader limit"
    );
    Ok(data)
}
