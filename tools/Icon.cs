using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

class IconMaker {
    static void Main(string[] args) {
        if(args.Length!=1)throw new ArgumentException();
        string dir=Path.GetFullPath(args[0]);
        int[] sizes={16,20,24,32,40,48,64,96,128,256};
        var parts=new List<byte[]>();
        foreach(int size in sizes) {
            using(var image=new Bitmap(size,size,PixelFormat.Format32bppArgb))
            using(var g=Graphics.FromImage(image)) {
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.ScaleTransform(size/256f,size/256f);
                // Three facets, with a negative-space inset, remain distinct at 16 px.
                using(var shade=new LinearGradientBrush(new Point(40,20),new Point(210,238),Color.FromArgb(255,195,106),Color.FromArgb(243,129,43)))
                    g.FillPolygon(shade,new Point[]{new Point(128,9),new Point(236,68),new Point(127,126),new Point(20,68)});
                using(var left=new LinearGradientBrush(new Point(46,80),new Point(133,243),Color.FromArgb(255,158,72),Color.FromArgb(232,101,22)))
                    g.FillPolygon(left,new Point[]{new Point(15,82),new Point(120,139),new Point(120,247),new Point(15,187)});
                using(var right=new LinearGradientBrush(new Point(148,95),new Point(220,217),Color.FromArgb(247,128,43),Color.FromArgb(187,71,14)))
                    g.FillPolygon(right,new Point[]{new Point(136,139),new Point(241,82),new Point(241,187),new Point(136,247)});
                using(var inset=new SolidBrush(Color.FromArgb(43,36,33)))
                    g.FillPolygon(inset,new Point[]{new Point(128,41),new Point(180,68),new Point(128,96),new Point(76,68)});
                using(var stream=new MemoryStream()){
                    image.Save(stream,ImageFormat.Png);
                    parts.Add(stream.ToArray());
                }
            }
        }
        File.WriteAllBytes(Path.Combine(dir,"icon.png"),parts[parts.Count-1]);
        using(var writer=new BinaryWriter(File.Create(Path.Combine(dir,"icon.ico")))){
            writer.Write((ushort)0);writer.Write((ushort)1);writer.Write((ushort)parts.Count);
            int offset=6+16*parts.Count;
            for(int i=0;i<parts.Count;i++){
                writer.Write((byte)(sizes[i]%256));writer.Write((byte)(sizes[i]%256));
                writer.Write((byte)0);writer.Write((byte)0);
                writer.Write((ushort)1);writer.Write((ushort)32);
                writer.Write(parts[i].Length);writer.Write(offset);offset+=parts[i].Length;
            }
            foreach(var part in parts)writer.Write(part);
        }
    }
}
