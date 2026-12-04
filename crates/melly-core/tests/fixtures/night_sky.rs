//! Generates a tiny v6 ZIM with a Zstandard cluster and synthetic passages.
use md5::{Digest, Md5};
use std::{fs, path::Path};

pub fn fixture(path: &Path) {
    const IMAGE: &[u8] = &[
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2,
        0, 0, 0, 123, 64, 232, 221, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 248, 127, 197, 65,
        74, 221, 5, 0, 12, 5, 2, 153, 38, 110, 34, 236, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96,
        130,
    ];
    let articles = [
        (
            b'C',
            0,
            "Libration",
            "Libration",
            "<h2 id='Geometry'>Geometry</h2><p>The angle of view shifts slightly.</p>",
        ),
        (
            b'C',
            0,
            "Moon",
            "Moon",
            "<p>Earth has a natural satellite.</p><h2 id='Motion'>Motion</h2><p>Tycho stays visible because the same lunar face points toward Earth.</p><p>See <a href='./Libration#Geometry'>libration</a>.</p><figure data-file-author='Test observatory' data-file-license='CC0'><img src='./orbit.png' alt='Two orbital positions'><figcaption>Two viewpoints of the same hemisphere.</figcaption></figure>",
        ),
        (b'C', 2, "orbit.png", "", ""),
        (b'M', 1, "Language", "Language", "eng"),
        (b'M', 1, "Title", "Title", "Night sky"),
    ];
    let mut data = vec![0u8; 80];
    data.extend_from_slice(b"text/html\0text/plain\0image/png\0\0");
    let mut offsets = Vec::new();
    let mut blobs = Vec::new();
    for (i, (ns, mime, url, title, content)) in articles.iter().enumerate() {
        offsets.push(data.len() as u64);
        data.extend_from_slice(&(*mime as u16).to_le_bytes());
        data.push(0);
        data.push(*ns);
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&(i as u32).to_le_bytes());
        data.extend_from_slice(url.as_bytes());
        data.push(0);
        data.extend_from_slice(title.as_bytes());
        data.push(0);
        blobs.push(if *mime == 2 {
            IMAGE
        } else {
            content.as_bytes()
        });
    }
    let dir = data.len() as u64;
    for off in &offsets {
        data.extend_from_slice(&off.to_le_bytes());
    }
    let cluster_ptr = data.len() as u64;
    data.extend_from_slice(&(cluster_ptr + 8).to_le_bytes());
    let mut cluster = Vec::new();
    let mut at = ((blobs.len() + 1) * 4) as u32;
    cluster.extend_from_slice(&at.to_le_bytes());
    for b in &blobs {
        at += b.len() as u32;
        cluster.extend_from_slice(&at.to_le_bytes());
    }
    for b in blobs {
        cluster.extend_from_slice(b);
    }
    data.push(5);
    data.extend(zstd::encode_all(cluster.as_slice(), 1).unwrap());
    let end = data.len() as u64;
    data[..4].copy_from_slice(&72173914u32.to_le_bytes());
    data[4..6].copy_from_slice(&6u16.to_le_bytes());
    data[6..8].copy_from_slice(&3u16.to_le_bytes());
    data[8..24].copy_from_slice(&[0x41; 16]);
    data[24..28].copy_from_slice(&(articles.len() as u32).to_le_bytes());
    data[28..32].copy_from_slice(&1u32.to_le_bytes());
    data[32..40].copy_from_slice(&dir.to_le_bytes());
    data[40..48].copy_from_slice(&u64::MAX.to_le_bytes());
    data[48..56].copy_from_slice(&cluster_ptr.to_le_bytes());
    data[56..64].copy_from_slice(&80u64.to_le_bytes());
    data[64..72].fill(0xff);
    data[72..80].copy_from_slice(&end.to_le_bytes());
    let checksum = Md5::digest(&data);
    data.extend_from_slice(&checksum);
    fs::write(path, data).unwrap();
}
